// Adapted from the recovered Manus command center. The layout, routes, sync
// state machine and freshness semantics are preserved; four couplings changed:
//
//   Manus OAuth        -> recovery-token session (useAuth / <Login/>)
//   server SSE stream  -> browser-side draft observer (useLiveDraft)
//   ad-hoc IndexedDB   -> workspace-keyed device store, so logout actually
//                         clears private state and a league switch cannot show
//                         the previous workspace
//   stateVersion fence -> semantic identity fence for Ω answers
//
// Everything else is the recovered product surface, including all eight NAV
// tabs and the ?route= deep link.

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { BrainCircuit, ChevronRight, Database, ExternalLink, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LiveDraftOmega } from "@/components/LiveDraftOmega";
import {
  AskResult, DashboardData, FreshnessBadge, IntelligenceData, NAV, RouteName, RoutePanel, SideNav,
} from "@/components/FantasyPanels";
import { Login } from "@/pages/Login";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useLiveDraft } from "@/lib/use-live-draft";
import { describeDraftDiscovery, resolveDraftAnalysisPolicy } from "@/lib/draft-integrity-ui.mjs";
import { deviceStore } from "@/lib/device";
import type { ProjectionEnvelope, Workspace } from "@/lib/device-store.mjs";
import {
  WORKSPACE_IDENTITY, admitsCachedProjection, loginRefreshKey, resolveWorkspaceIdentity,
  workspaceTransition,
} from "@/lib/workspace-identity.mjs";
import { canTriggerManualRefresh, shouldAttemptLoginRefresh } from "@/shared/fantasy-sync-policy";
import { transitionSyncUiStatus, type SyncUiStatus } from "@/shared/fantasy-sync-ui";
import { shouldRefreshDraftDiscovery } from "@b1mu/engine/live-draft-projection";

// Freshness answers "how current is the last VERIFIED observation".
// Completeness ("how much did we actually see") is a separate dimension and is
// returned as `evidence`. They must not be merged: a partial result taken one
// second ago is fresh but incomplete, and a complete result from an hour ago is
// stale but whole.
//
// The subtlety this fixes: freshness is measured from `completedAt`, which is
// now written ONLY on a complete observation. A fresh partial result therefore
// has no completedAt, so it correctly reads STALE-with-respect-to-full-sync
// rather than being labelled LIVE-complete off its attempt timestamp.
function getFreshness(data: DashboardData | null, online: boolean): "LIVE" | "STALE" | "OFFLINE" {
  if (!online) return "OFFLINE";
  const stamp = data?.selectedLeague?.lastSyncedAt ?? data?.latestSync?.completedAt;
  return stamp && Date.now() - new Date(stamp).getTime() < 5 * 60 * 1000 ? "LIVE" : "STALE";
}

/** Completeness of the most recent attempt, reported alongside freshness. */
function getCompleteness(data: DashboardData | null): "COMPLETE" | "PARTIAL" | "UNAVAILABLE" | "UNKNOWN" {
  const evidence = (data as any)?.evidence;
  if (!evidence) return "UNKNOWN";
  if (evidence.complete) return "COMPLETE";
  return evidence.status === "UNAVAILABLE" ? "UNAVAILABLE" : "PARTIAL";
}

function SyncSetup({ defaults, syncing, onSync }: { defaults: DashboardData | null; syncing: boolean; onSync: (username: string, season: string) => void }) {
  const [username, setUsername] = useState(defaults?.preferences?.sleeperUsername ?? "");
  const [season, setSeason] = useState(defaults?.preferences?.selectedSeason ?? "2026");
  const submit = (event: FormEvent) => { event.preventDefault(); onSync(username.trim(), season.trim()); };
  return <form onSubmit={submit} className="grid gap-3 border border-dashed border-cyan-300/30 bg-cyan-300/[.04] p-5 sm:grid-cols-[1fr_120px_auto]">
    <div><label className="mb-1 block text-xs font-semibold uppercase tracking-[.15em] text-slate-400">Sleeper username</label><Input value={username} onChange={(event) => setUsername(event.target.value)} required placeholder="Your Sleeper username" className="rounded-none border-white/15 bg-black/20" /></div>
    <div><label className="mb-1 block text-xs font-semibold uppercase tracking-[.15em] text-slate-400">Season</label><Input value={season} onChange={(event) => setSeason(event.target.value)} required inputMode="numeric" pattern="20\d{2}" className="rounded-none border-white/15 bg-black/20" /></div>
    <Button type="submit" disabled={syncing} className="self-end rounded-none bg-[#8d75ff] font-bold text-white hover:bg-[#9d89ff]">{syncing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Database className="h-4 w-4" />}Sync league</Button>
  </form>;
}

/**
 * Device storage refused a write. This degrades the offline/persistence feature
 * only — the live app is unaffected — but it is stated rather than swallowed:
 * claiming to have persisted or cleared what the browser refused is exactly the
 * unearned assertion this project forbids.
 */
function DeviceCacheNotice() {
  return <p className="mb-4 border-l-2 border-amber-300/50 bg-amber-300/[.05] px-3 py-2 text-xs leading-5 text-amber-100/80">
    DEVICE_CACHE_UNAVAILABLE — this browser refused to store private state, so nothing is being kept
    on this device: no offline snapshot, no sync or Ω history, no draft queue. Live reads are
    unaffected. Nothing was persisted, so there is also nothing here for a later sign-out to clear.
  </p>;
}

/**
 * The device record, restored on load.
 *
 * The README states sync receipts and Ω history live in device-local IndexedDB.
 * Writing them without ever reading them back would leave that claim unearned,
 * so they are restored and shown here — labelled per-device, because that is
 * what they are: no server holds them, and another device shows a different
 * list.
 */
function DeviceRecord({ history }: { history: { sync: any[]; leagueOmega: any[] } }) {
  const total = history.sync.length + history.leagueOmega.length;
  if (!total) return null;
  const receipt = history.sync.at(-1);
  const answer = history.leagueOmega.at(-1);
  return <details className="mt-5 border border-white/10 bg-black/20 px-4 py-3 text-xs text-slate-400">
    <summary className="cursor-pointer font-semibold text-slate-300">
      Device record · {history.sync.length} sync receipt{history.sync.length === 1 ? "" : "s"} · {history.leagueOmega.length} Ω answer{history.leagueOmega.length === 1 ? "" : "s"}
    </summary>
    <p className="mt-2 leading-5">
      Kept on this device only, newest last, bounded retention. Signing out clears them; another
      device has its own list.
    </p>
    {receipt ? <p className="mt-2 font-mono text-[11px] text-slate-500">
      last sync · {receipt.status ?? "unknown"}
      {receipt.complete === false ? " · partial evidence" : ""}
      {receipt.completedAt ? ` · ${new Date(receipt.completedAt).toLocaleString()}` : " · never completed"}
    </p> : null}
    {answer?.answer ? <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">last Ω · {String(answer.answer)}</p> : null}
  </details>;
}

function MobileSleeperCompanion() {
  return <a href="https://sleeper.app/" target="_blank" rel="noreferrer" className="flex items-center justify-between border border-white/10 bg-[#0d131e] px-4 py-3 text-sm font-semibold text-white">
    <span>Sleeper companion · open native app when supported</span><ExternalLink className="h-4 w-4 text-cyan-300" />
  </a>;
}

export default function FantasyCommandCenter() {
  const { loading, user, logout, refresh: refreshAuth } = useAuth();
  const enabled = Boolean(user);

  const dashboardQuery = trpc.fantasy.dashboard.useQuery(undefined, { enabled, retry: false });
  const intelligenceQuery = trpc.fantasy.intelligence.useQuery(undefined, { enabled, retry: false });
  const preferencesQuery = trpc.fantasy.preferences.useQuery(undefined, { enabled, retry: false });
  const liveDraftQuery = trpc.fantasy.liveDraft.useQuery(undefined, {
    enabled: Boolean(user && preferencesQuery.data?.sleeperUserId),
    retry: 2,
    retryDelay: (attempt) => Math.min(1_000 * (2 ** attempt), 5_000),
    refetchInterval: (query) => query.state.status === "error" ? 3_000 : false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const utils = trpc.useUtils();

  const [route, setRoute] = useState<RouteName>(() => {
    const requested = new URLSearchParams(window.location.search).get("route");
    return NAV.some((item) => item.name === requested) ? requested as RouteName : "Ω Home";
  });
  const [online, setOnline] = useState(() => navigator.onLine);
  // The capsule is held as the STAMPED envelope, not the bare projection: it
  // outlives the read in React state, and only its own stamp can prove which
  // workspace it belongs to once the identity moves.
  const [capsule, setCapsule] = useState<ProjectionEnvelope<DashboardData> | null>(null);
  const [askResult, setAskResult] = useState<AskResult | null>(null);
  const [syncUiStatus, setSyncUiStatus] = useState<SyncUiStatus>("idle");
  const [deviceCacheDegraded, setDeviceCacheDegraded] = useState(false);
  const [deviceHistory, setDeviceHistory] = useState<{ sync: any[]; leagueOmega: any[] }>({ sync: [], leagueOmega: [] });
  const autoSync = useRef(false);
  const syncWatchdog = useRef<number | null>(null);
  const lastWorkspace = useRef<Workspace | null>(null);

  const beginSync = () => {
    if (syncWatchdog.current) window.clearTimeout(syncWatchdog.current);
    setSyncUiStatus(transitionSyncUiStatus(syncUiStatus, { type: "begin" }).status);
    syncWatchdog.current = window.setTimeout(() => {
      const recovery = transitionSyncUiStatus("running", { type: "watchdog" });
      setSyncUiStatus(recovery.status);
      if (recovery.invalidateDashboard) void utils.fantasy.dashboard.invalidate();
      toast.error("Sync did not reach a terminal state in time. Use Refresh to check current state.");
    }, 20_000);
  };
  const finishSync = (status: SyncUiStatus) => {
    if (syncWatchdog.current) window.clearTimeout(syncWatchdog.current);
    syncWatchdog.current = null;
    setSyncUiStatus(status);
  };
  const invalidateAll = () => Promise.all([
    utils.fantasy.dashboard.invalidate(),
    utils.fantasy.intelligence.invalidate(),
    utils.fantasy.preferences.invalidate(),
    utils.fantasy.liveDraft.invalidate(),
  ]);

  const sync = trpc.fantasy.sync.useMutation({
    onMutate: beginSync,
    onSuccess: () => {
      finishSync(transitionSyncUiStatus("running", { type: "success" }).status);
      void invalidateAll();
      toast.success("Sleeper workspace synchronized.");
    },
    onError: (error) => {
      const recovery = transitionSyncUiStatus("running", { type: "failure" });
      finishSync(recovery.status);
      if (recovery.invalidateDashboard) void utils.fantasy.dashboard.invalidate();
      toast.error(error.message);
    },
  });
  const refresh = trpc.fantasy.refresh.useMutation({
    onMutate: beginSync,
    // A refresh that returns partial evidence must not report success. The
    // server already decided; the UI reflects that decision rather than
    // assuming a 200 means everything was observed.
    onSuccess: (result: any) => {
      const outcome = result?.latestSync?.status === "partial" ? "partial" as const : "success" as const;
      finishSync(transitionSyncUiStatus("running", { type: outcome }).status);
      void invalidateAll();
      if (result?.evidence?.complete === false) toast.warning("League state refreshed with partial evidence — some sources were unavailable.");
      else toast.success("League state refreshed.");
    },
    onError: (error) => {
      const recovery = transitionSyncUiStatus("running", { type: "failure" });
      finishSync(recovery.status);
      if (recovery.invalidateDashboard) void utils.fantasy.dashboard.invalidate();
      toast.error(error.message);
    },
  });
  const ask = trpc.fantasy.askOmega.useMutation({
    onSuccess: (result) => setAskResult(result as AskResult),
    onError: (error) => toast.error(error.message),
  });
  const draftAskMutation = trpc.fantasy.askDraftOmega.useMutation();

  // IDENTITY BEFORE DATA. Nothing private is read until auth.me and preferences
  // have together resolved the immutable Sleeper user id and the selected
  // league. A session alone is not identity.
  const workspaceIdentity = resolveWorkspaceIdentity({
    user,
    prefs: preferencesQuery.data,
    prefsLoading: preferencesQuery.isLoading,
  });
  const workspace = workspaceIdentity.workspace;

  // The draft queue is a shortlist of the players this operator is targeting —
  // private state, bound to the workspace, cleared by logout. Null until the
  // workspace is known, so it can never be read under the wrong identity, and
  // memoized so the consumer's read effect is not re-fired every render.
  const queueStore = useMemo(() => (workspace
    ? {
        read: (id: string) => deviceStore.readQueue(workspace, id),
        write: (id: string, ids: string[]) => {
          void deviceStore.writeQueue(workspace, id, ids).then((result) => {
            if (!result.ok) setDeviceCacheDegraded(true);
          });
        },
      }
    : null), [workspace?.sleeperUserId, workspace?.leagueId]);

  const live = dashboardQuery.data as DashboardData | undefined;
  // Cached private state is only ever a fallback for a session that already
  // exists, and only for the workspace it was observed in — a capsule whose
  // stamp does not match the resolved identity is suppressed rather than shown
  // while the transition settles.
  const data = live ?? (admitsCachedProjection(workspaceIdentity, capsule) ? capsule!.data : null);
  const intelligence = (intelligenceQuery.data ?? null) as IntelligenceData | null;
  const draftInitial = liveDraftQuery.data as any;
  const draftId = draftInitial?.primaryDraftId ?? null;
  const draftAnalysisPolicy = resolveDraftAnalysisPolicy(draftInitial?.analysisPolicy);
  const draftDiscoveryHealth = describeDraftDiscovery({
    isError: liveDraftQuery.isError,
    isLoading: liveDraftQuery.isLoading,
    hasData: liveDraftQuery.data != null,
    errorMessage: liveDraftQuery.error instanceof Error ? liveDraftQuery.error.message : null,
    selectionStatus: draftInitial?.draftSelection ?? null,
  });

  const draft = useLiveDraft({
    draftId,
    sleeperUserId: preferencesQuery.data?.sleeperUserId ?? null,
    userRosterId: draftInitial?.userRosterId ?? null,
    userRosterStatus: draftInitial?.userRosterStatus ?? null,
    leagueId: preferencesQuery.data?.leagueId ?? null,
    enabled: Boolean(user && draftId),
    askDraftOmega: (input) => draftAskMutation.mutateAsync(input),
    modelEnabled: draftAnalysisPolicy.modelEnabled,
    models: draftAnalysisPolicy.models,
    egressPolicyVersion: draftAnalysisPolicy.egressPolicyVersion,
  });
  const isDraftLive = !draft.state?.draftCompleted
    && ["drafting", "pre_draft"].includes(String(draft.state?.status ?? draftInitial?.status ?? ""));

  // Browser pick polling observes one selected draft. Once that board reaches
  // its declared final pick, reopen league-level draft discovery until Sleeper
  // either marks it complete, selects an upcoming draft, or reports no current
  // draft. Completed history is never kept alive as the primary by inertia.
  useEffect(() => {
    if (!shouldRefreshDraftDiscovery({
      observedDraftId: draft.state?.draftId ?? null,
      primaryDraftId: draftId,
      draftCompleted: Boolean(draft.state?.draftCompleted),
      status: draft.state?.status ?? null,
      phase: draft.state?.phase ?? null,
    })) return undefined;

    void liveDraftQuery.refetch();
    const interval = window.setInterval(() => void liveDraftQuery.refetch(), 5_000);
    return () => window.clearInterval(interval);
  }, [
    draft.state?.draftCompleted,
    draft.state?.draftId,
    draft.state?.phase,
    draft.state?.status,
    draftId,
    liveDraftQuery.refetch,
  ]);

  useEffect(() => {
    const persistedStatus = data?.latestSync?.status;
    const reconciled = transitionSyncUiStatus(syncUiStatus, { type: "reconcile", persistedStatus });
    if (reconciled.status !== syncUiStatus && (reconciled.status === "completed" || reconciled.status === "failed")) {
      finishSync(reconciled.status);
    }
  }, [syncUiStatus, data?.latestSync?.status]);

  useEffect(() => {
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js");
  }, []);

  // Ordered workspace transition:
  //   suppress old-cache fallback -> rotate the old private records away ->
  //   establish the new identity -> load ONLY the new workspace's cache.
  // The old capsule is dropped from state first, so no render between the two
  // steps can straddle two workspaces.
  useEffect(() => {
    if (workspaceIdentity.status !== WORKSPACE_IDENTITY.RESOLVED || !workspace) {
      setCapsule(null);
      setDeviceHistory({ sync: [], leagueOmega: [] });
      if (workspaceIdentity.status === WORKSPACE_IDENTITY.ANONYMOUS) lastWorkspace.current = null;
      return;
    }

    const move = workspaceTransition(lastWorkspace.current, workspace);
    let current = true;
    setCapsule(null);
    setDeviceHistory({ sync: [], leagueOmega: [] });

    void (async () => {
      if (move.rotate) {
        await deviceStore.rotateWorkspace(move.from, move.to);
        // The login-refresh guard is per-mount; a genuine workspace change is a
        // new workspace to refresh, not the one already handled.
        autoSync.current = false;
      }
      lastWorkspace.current = workspace;
      const [envelope, sync, leagueOmega] = await Promise.all([
        deviceStore.readProjection<DashboardData>(workspace),
        deviceStore.readHistory<any>(workspace, "sync"),
        deviceStore.readHistory<any>(workspace, "leagueOmega"),
      ]);
      if (!current) return;
      setCapsule(envelope);
      setDeviceHistory({ sync, leagueOmega });
    })();

    return () => { current = false; };
  }, [workspaceIdentity.status, workspace?.sleeperUserId, workspace?.leagueId]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, []);

  // Persist the projection and the receipt/answer histories the README claims
  // are kept on this device. A refused write is reported, never assumed.
  useEffect(() => {
    if (!live || !workspace) return;
    void deviceStore.writeProjection(workspace, live).then((result) => {
      if (!result.ok) setDeviceCacheDegraded(true);
    });
  }, [live, workspace?.sleeperUserId, workspace?.leagueId]);

  useEffect(() => {
    const receipt = data?.latestSync;
    if (!receipt || !workspace) return;
    void deviceStore.appendHistory(workspace, "sync", {
      status: receipt.status,
      attemptedAt: (receipt as any).attemptedAt ?? null,
      completedAt: receipt.completedAt ?? null,
      complete: (data as any)?.evidence?.complete ?? null,
    }).then((result) => { if (!result.ok) setDeviceCacheDegraded(true); });
  }, [data?.latestSync?.status, data?.latestSync?.completedAt, workspace?.sleeperUserId, workspace?.leagueId]);

  useEffect(() => {
    if (!askResult || !workspace) return;
    void deviceStore.appendHistory(workspace, "leagueOmega", askResult)
      .then((result) => { if (!result.ok) setDeviceCacheDegraded(true); });
  }, [askResult, workspace?.sleeperUserId, workspace?.leagueId]);

  // Draft Ω answers are kept per draft within the workspace, so switching draft
  // does not blend two boards' reasoning into one history.
  useEffect(() => {
    if (!draft.omega || !workspace || !draftId) return;
    void deviceStore.appendHistory(workspace, `draft:${draftId}:omega`, draft.omega)
      .then((result) => { if (!result.ok) setDeviceCacheDegraded(true); });
  }, [draft.omega, draftId, workspace?.sleeperUserId, workspace?.leagueId]);

  useEffect(() => {
    if (!user || preferencesQuery.isLoading || dashboardQuery.isLoading || autoSync.current) return;
    // The marker is namespaced by workspace: keyed on the session user alone, a
    // league switch inherited the previous workspace's "already refreshed" mark.
    const refreshKey = loginRefreshKey(workspaceIdentity);
    if (!refreshKey) return;
    autoSync.current = true;
    const lastSyncedAt = data?.selectedLeague?.lastSyncedAt ?? data?.latestSync?.completedAt;
    if (shouldAttemptLoginRefresh({
      hasConfiguredSleeper: Boolean(preferencesQuery.data?.sleeperUsername),
      lastSyncedAt,
      hasSessionAttempted: Boolean(sessionStorage.getItem(refreshKey)),
    })) {
      sessionStorage.setItem(refreshKey, "1");
      refresh.mutate();
    }
  }, [user, preferencesQuery.isLoading, dashboardQuery.isLoading, preferencesQuery.data?.sleeperUsername,
      workspace?.sleeperUserId, workspace?.leagueId,
      data?.selectedLeague?.lastSyncedAt, data?.latestSync?.completedAt]);

  useEffect(() => () => { if (syncWatchdog.current) window.clearTimeout(syncWatchdog.current); }, []);

  if (loading) {
    return <main className="grid min-h-dvh place-items-center bg-[#070b12] text-cyan-200"><BrainCircuit className="h-8 w-8 animate-pulse" /></main>;
  }
  if (!user) return <Login onAuthenticated={() => void refreshAuth()} />;

  const startSync = (sleeperUsername: string, season: string) => sync.mutate({ sleeperUsername, season });
  const stamp = data?.selectedLeague?.lastSyncedAt ?? data?.latestSync?.completedAt;
  const currentSyncStatus = syncUiStatus === "idle" ? (data?.latestSync?.status ?? "not configured") : syncUiStatus;
  const hasLeague = Boolean(data?.selectedLeague);
  const view = data ?? ({ rosterSnapshots: [], matchups: [], transactions: [], players: [] } as unknown as DashboardData);
  const syncing = !canTriggerManualRefresh(syncUiStatus);
  const freshness = getFreshness(data, online);
  const completeness = getCompleteness(data);

  const routeContent = route === "Draft"
    ? <LiveDraftOmega
        data={draftInitial}
        state={draft.state}
        sourceHealth={draftDiscoveryHealth ?? draft.sourceHealth}
        transport={draft.transport}
        omega={draft.omega}
        omegaRunStatus={draft.omegaRunStatus}
        inDoubt={draft.inDoubt}
        recovery={draft.recovery}
        queueStore={queueStore}
        onAsk={(question: string) => void draft.ask(question)}
        asking={draftAskMutation.isPending}
      />
    : <RoutePanel route={route} data={view} intelligence={intelligence} askResult={askResult} onAsk={(question) => ask.mutate({ question })} asking={ask.isPending} />;

  return <div className="min-h-dvh bg-[#070b12] text-slate-100">
    <div className="hidden min-h-dvh lg:grid lg:grid-cols-[230px_minmax(0,1fr)]">
      <aside className="sticky top-0 flex h-dvh flex-col border-r border-white/10 bg-[#0b101a] p-4">
        <div className="mb-8 flex items-center gap-3 px-2"><div className="grid h-9 w-9 place-items-center bg-[#8d75ff] text-[#070b12]"><BrainCircuit className="h-5 w-5" /></div><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-cyan-300">Private PWA</p><p className="font-semibold">B1μ Edge Ω</p></div></div>
        <SideNav route={route} setRoute={setRoute} draftLive={isDraftLive} />
        <div className="mt-auto space-y-3 border-t border-white/10 pt-4">
          <p className="px-2 text-xs text-slate-500">Operator session</p>
          <Button variant="ghost" onClick={() => void logout().then((cleared) => {
            // The session is gone either way. What the device still holds is a
            // separate fact, and the operator is told when it could not be
            // cleared rather than left to assume it was.
            if (cleared && !cleared.ok) toast.warning("Signed out, but this browser refused to clear its private cache. Clear site data for this page to remove it.");
          })} className="w-full justify-start rounded-none text-slate-400 hover:bg-white/[.06] hover:text-white"><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
        </div>
      </aside>
      <main className="min-w-0 p-6 xl:p-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-500"><ShieldCheck className="h-4 w-4 text-cyan-300" />Server-proxied Sleeper · browser Ω runtime <span className="border-l border-white/10 pl-2 uppercase tracking-[.12em] text-slate-400">sync: {currentSyncStatus}</span></div>
          <div className="flex items-center gap-3">
            <FreshnessBadge state={freshness} stamp={stamp} completeness={completeness} />
            <Button onClick={() => refresh.mutate()} disabled={syncing || !data?.preferences?.sleeperUsername} variant="outline" className="rounded-none border-white/15 bg-transparent hover:bg-white/5"><RefreshCw className={`mr-2 h-4 w-4 ${syncing ? "animate-spin" : ""}`} />Refresh</Button>
          </div>
        </div>
        {deviceCacheDegraded ? <DeviceCacheNotice /> : null}
        {!hasLeague
          ? <SyncSetup defaults={data} onSync={startSync} syncing={syncing} />
          : <div className="grid min-h-[calc(100dvh-9rem)] grid-cols-[minmax(0,1fr)_minmax(360px,.82fr)] gap-5">
              <section className="min-w-0 overflow-hidden border border-white/10 bg-[#0d131e] p-5 xl:p-7">{routeContent}<DeviceRecord history={deviceHistory} /></section>
              <aside className="overflow-hidden border border-white/10 bg-[#0d131e]">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><div><p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">Real Sleeper</p><p className="text-sm font-semibold">Draft and league actions stay there</p></div><a href="https://sleeper.app/" target="_blank" rel="noreferrer" aria-label="Open Sleeper" className="grid h-11 w-11 place-items-center text-cyan-300"><ExternalLink className="h-4 w-4" /></a></div>
                <div className="grid h-[calc(100%-65px)] min-h-[560px] place-items-center p-6 text-center">
                  <div>
                    <p className="text-sm leading-6 text-slate-400">Sleeper is the action surface. This workspace reads it and never writes to it.</p>
                    <a href="https://sleeper.app/" target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 border border-cyan-300/30 bg-cyan-300/[.06] px-4 py-2 text-sm font-semibold text-cyan-200">Open Sleeper <ChevronRight className="h-4 w-4" /></a>
                  </div>
                </div>
              </aside>
            </div>}
      </main>
    </div>

    <div className="lg:hidden">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-white/10 bg-[#0b101a]/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center gap-2"><div className="grid h-8 w-8 place-items-center bg-[#8d75ff] text-[#070b12]"><BrainCircuit className="h-4 w-4" /></div><span className="font-semibold">B1μ Ω</span>{isDraftLive ? <span className="text-[9px] font-black uppercase tracking-[.1em] text-cyan-300">● draft live</span> : <span className="text-[9px] uppercase tracking-[.1em] text-slate-500">{currentSyncStatus}</span>}</div>
        <FreshnessBadge state={freshness} stamp={stamp} completeness={completeness} />
      </header>
      <main className="p-3 pb-24">{deviceCacheDegraded ? <DeviceCacheNotice /> : null}{!hasLeague ? <SyncSetup defaults={data} onSync={startSync} syncing={syncing} /> : <div className="space-y-3"><section className="overflow-hidden border border-white/10 bg-[#0d131e] p-4">{routeContent}<DeviceRecord history={deviceHistory} /></section>{route !== "Draft" ? <MobileSleeperCompanion /> : null}</div>}</main>
      <nav className="fixed inset-x-0 bottom-0 z-30 flex gap-0.5 overflow-x-auto border-t border-white/10 bg-[#0b101a]/95 px-[max(.35rem,env(safe-area-inset-left))] pb-[max(.45rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur">
        {NAV.map((item) => {
          const Icon = item.icon;
          const draftActive = item.name === "Draft" && isDraftLive;
          return <button key={item.name} onClick={() => setRoute(item.name)} className={`flex min-h-11 min-w-[58px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1 text-[9px] ${route === item.name ? "text-cyan-300" : draftActive ? "text-cyan-400" : "text-slate-500"}`}><Icon className="h-4 w-4" /><span className="whitespace-nowrap">{draftActive ? "● Draft" : item.name.replace("Ω ", "")}</span></button>;
        })}
      </nav>
    </div>
  </div>;
}

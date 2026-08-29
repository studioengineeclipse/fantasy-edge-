// Adapted from the recovered Manus command center. The layout, routes, sync
// state machine and freshness semantics are preserved; four couplings changed:
//
//   Manus OAuth        -> recovery-token session (useAuth / <Login/>)
//   server SSE stream  -> browser-side draft observer (useLiveDraft)
//   ad-hoc IndexedDB   -> device-cache, so logout actually clears private state
//   stateVersion fence -> semantic identity fence for Ω answers
//
// Everything else is the recovered product surface, including all eight NAV
// tabs and the ?route= deep link.

import { FormEvent, useEffect, useRef, useState } from "react";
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
import { readPrivate, writePrivate } from "@/lib/device-cache";
import { canTriggerManualRefresh, shouldAttemptLoginRefresh } from "@/shared/fantasy-sync-policy";
import { transitionSyncUiStatus, type SyncUiStatus } from "@/shared/fantasy-sync-ui";

const CAPSULE_KEY = "b1mu.last-known-state.v1";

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
    retry: false,
    refetchOnWindowFocus: false,
  });
  const utils = trpc.useUtils();

  const [route, setRoute] = useState<RouteName>(() => {
    const requested = new URLSearchParams(window.location.search).get("route");
    return NAV.some((item) => item.name === requested) ? requested as RouteName : "Ω Home";
  });
  const [online, setOnline] = useState(() => navigator.onLine);
  const [capsule, setCapsule] = useState<DashboardData | null>(null);
  const [askResult, setAskResult] = useState<AskResult | null>(null);
  const [syncUiStatus, setSyncUiStatus] = useState<SyncUiStatus>("idle");
  const autoSync = useRef(false);
  const syncWatchdog = useRef<number | null>(null);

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

  const live = dashboardQuery.data as DashboardData | undefined;
  // Cached private state is only ever a fallback for a session that already
  // exists — never something an unauthenticated visitor can surface.
  const data = live ?? (user ? capsule : null);
  const intelligence = (intelligenceQuery.data ?? null) as IntelligenceData | null;
  const draftInitial = liveDraftQuery.data as any;
  const draftId = draftInitial?.primaryDraftId ?? null;

  const draft = useLiveDraft({
    draftId,
    sleeperUserId: preferencesQuery.data?.sleeperUserId ?? null,
    leagueId: preferencesQuery.data?.leagueId ?? null,
    enabled: Boolean(user && draftId),
    askDraftOmega: (input) => draftAskMutation.mutateAsync(input),
  });
  const isDraftLive = ["drafting", "pre_draft"].includes(String(draft.state?.status ?? draftInitial?.status ?? ""));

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

  useEffect(() => {
    if (!user) { setCapsule(null); return; }
    void readPrivate<DashboardData>(CAPSULE_KEY).then(setCapsule);
  }, [user]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, []);

  useEffect(() => { if (live) void writePrivate(CAPSULE_KEY, live); }, [live]);

  useEffect(() => {
    if (!user || preferencesQuery.isLoading || dashboardQuery.isLoading || autoSync.current) return;
    autoSync.current = true;
    const refreshKey = `b1mu-login-refresh-${user.id}`;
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
        sourceHealth={draft.sourceHealth}
        transport={draft.transport}
        omega={draft.omega}
        omegaRunStatus={draft.omegaRunStatus}
        inDoubt={draft.inDoubt}
        recovery={draft.recovery}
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
          <Button variant="ghost" onClick={() => void logout()} className="w-full justify-start rounded-none text-slate-400 hover:bg-white/[.06] hover:text-white"><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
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
        {!hasLeague
          ? <SyncSetup defaults={data} onSync={startSync} syncing={syncing} />
          : <div className="grid min-h-[calc(100dvh-9rem)] grid-cols-[minmax(0,1fr)_minmax(360px,.82fr)] gap-5">
              <section className="min-w-0 overflow-hidden border border-white/10 bg-[#0d131e] p-5 xl:p-7">{routeContent}</section>
              <aside className="overflow-hidden border border-white/10 bg-[#0d131e]">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><div><p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">Real Sleeper</p><p className="text-sm font-semibold">Draft and league actions stay there</p></div><a href="https://sleeper.app/" target="_blank" rel="noreferrer" className="text-cyan-300"><ExternalLink className="h-4 w-4" /></a></div>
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
      <main className="p-3 pb-24">{!hasLeague ? <SyncSetup defaults={data} onSync={startSync} syncing={syncing} /> : <div className="space-y-3"><section className="overflow-hidden border border-white/10 bg-[#0d131e] p-4">{routeContent}</section>{route !== "Draft" ? <MobileSleeperCompanion /> : null}</div>}</main>
      <nav className="fixed inset-x-0 bottom-0 z-30 flex gap-0.5 overflow-x-auto border-t border-white/10 bg-[#0b101a]/95 px-[max(.35rem,env(safe-area-inset-left))] pb-[max(.45rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur">
        {NAV.map((item) => {
          const Icon = item.icon;
          const draftActive = item.name === "Draft" && isDraftLive;
          return <button key={item.name} onClick={() => setRoute(item.name)} className={`flex min-w-[58px] flex-1 flex-col items-center gap-0.5 px-1 py-1 text-[9px] ${route === item.name ? "text-cyan-300" : draftActive ? "text-cyan-400" : "text-slate-500"}`}><Icon className="h-4 w-4" /><span className="whitespace-nowrap">{draftActive ? "● Draft" : item.name.replace("Ω ", "")}</span></button>;
        })}
      </nav>
    </div>
  </div>;
}

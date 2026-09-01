import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertTriangle, Bot, Clock, ExternalLink, ListOrdered, Plus, Radio, Sparkles, Users, WifiOff, X } from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { buildDraftBoard, deriveOnClockDecision } from "@/lib/live-draft-view-model.mjs";
import { describeDraftProgress, describeSlotEvidence } from "@/lib/draft-integrity-ui.mjs";

const POSITION_TONE: Record<string, string> = {
  QB: "bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-400/25",
  RB: "bg-emerald-500/15 text-emerald-200 border-emerald-400/25",
  WR: "bg-sky-500/15 text-sky-200 border-sky-400/25",
  TE: "bg-amber-500/15 text-amber-200 border-amber-400/25",
};

type TabName = "Board" | "Players" | "Queue" | "My Team" | "Ω Live";

function transportTone(transport: string) {
  if (transport === "LIVE") return "border-emerald-400/30 bg-emerald-400/10 text-emerald-200";
  if (transport === "OFFLINE") return "border-slate-500/30 bg-slate-500/10 text-slate-300";
  return "border-amber-400/30 bg-amber-400/10 text-amber-200";
}

function slotEvidenceTone(severity: string) {
  if (severity === "VERIFIED") return "border-emerald-400/30 bg-emerald-400/10 text-emerald-200";
  if (severity === "DANGER") return "border-rose-400/30 bg-rose-400/10 text-rose-200";
  return "border-amber-400/30 bg-amber-400/10 text-amber-200";
}

function Position({ value }: { value?: string | null }) {
  const position = value ?? "?";
  return <span className={`inline-flex min-w-8 justify-center border px-1.5 py-0.5 text-[10px] font-black ${POSITION_TONE[position] ?? "border-white/10 bg-white/[.04] text-slate-300"}`}>{position}</span>;
}

function CapabilityNotice({ children }: { children: React.ReactNode }) {
  return <div className="flex items-start gap-2 border-y border-amber-300/15 bg-amber-300/[.045] px-3 py-2 text-xs leading-5 text-amber-100/80"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />{children}</div>;
}

function openSleeper() {
  const href = "https://sleeper.app/";
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) window.location.assign(href);
  else window.open(href, "_blank", "noopener,noreferrer");
}

function CandidateRow({ candidate, queued, onQueue, highlighted }: { candidate: any; queued: boolean; onQueue: () => void; highlighted?: boolean }) {
  return <div className={`grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 border-b border-white/[.07] px-3 py-2.5 ${highlighted ? "bg-cyan-300/[.07]" : "hover:bg-white/[.025]"}`}>
    <Position value={candidate.position} />
    <div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-100">{candidate.name}</p><p className="truncate text-[10px] text-slate-500">{candidate.team ?? "FA"} · {candidate.needTier === "REQUIRED" ? "roster need" : "depth"}</p></div>
    <div className="text-right"><p className="text-[10px] font-bold text-slate-300">{candidate.searchRank != null ? `SR ${candidate.searchRank}` : "UNR"}</p><p className="text-[9px] text-slate-600">Sleeper</p></div>
    <button onClick={onQueue} className={`grid h-11 w-11 place-items-center border ${queued ? "border-cyan-300/40 bg-cyan-300/10 text-cyan-200" : "border-white/10 text-slate-500 hover:text-white"}`} aria-label={queued ? `Remove ${candidate.name} from queue` : `Add ${candidate.name} to queue`}>{queued ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}</button>
  </div>;
}

function DraftBoard({ state }: { state: any }) {
  const rows = useMemo(() => buildDraftBoard(state), [state]);
  return <div className="overflow-x-auto">
    <div className="min-w-[720px]">
      <div className="grid grid-cols-[54px_repeat(var(--teams),minmax(96px,1fr))] border-b border-white/10 bg-[#090e16] px-0 text-[10px] uppercase tracking-[.12em] text-slate-500" style={{ "--teams": state.teams } as React.CSSProperties}>
        <div className="p-2">Rnd</div>{Array.from({ length: state.teams }, (_, index) => <div key={index} className="border-l border-white/[.06] p-2 text-center">Slot {index + 1}</div>)}
      </div>
      {rows.map((row: any) => <div key={row.round} className="grid grid-cols-[54px_repeat(var(--teams),minmax(96px,1fr))]" style={{ "--teams": state.teams } as React.CSSProperties}>
        <div className="grid place-items-center border-b border-white/[.06] bg-[#090e16] text-xs font-bold text-slate-500">{row.round}</div>
        {row.cells.map((cell: any) => <div key={cell.pickNo} className={`min-h-16 border-b border-l border-white/[.06] p-2 ${cell.current ? "bg-cyan-300/[.09] ring-1 ring-inset ring-cyan-300/35" : "bg-[#0d131e]"}`}>
          <p className="mb-1 text-[9px] text-slate-600">{cell.pickNo}</p>
          {cell.pick ? <><div className="flex items-center gap-1"><Position value={cell.pick.position} /><span className="truncate text-[11px] font-semibold text-white">{cell.pick.playerName}</span></div><p className="mt-1 truncate text-[9px] text-slate-500">{cell.pick.team ?? ""}</p></> : cell.current ? <p className="text-[10px] font-bold uppercase tracking-[.12em] text-cyan-200">ON CLOCK</p> : <p className="text-[10px] text-slate-700">—</p>}
        </div>)}
      </div>)}
    </div>
  </div>;
}

export function OmegaPanel({ omega, omegaRunStatus, state, question, setQuestion, onAsk, asking }: { omega: any; omegaRunStatus: string; state: any; question: string; setQuestion: (value: string) => void; onAsk: (question: string) => void; asking: boolean }) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (question.trim()) onAsk(question.trim()); };
  return <div className="space-y-3 p-3">
    <div className="flex items-center justify-between"><div className="flex items-center gap-2"><Bot className="h-4 w-4 text-violet-300" /><p className="text-xs font-black uppercase tracking-[.13em] text-violet-200">Ω Live</p>{omegaRunStatus === "RECALCULATING" ? <span className="animate-pulse text-[9px] font-black uppercase tracking-[.12em] text-cyan-300">Recalculating now</span> : null}</div><span className="text-[10px] text-slate-500">state v{state.stateVersion}</span></div>
    {!omega ? <div className="border-l-2 border-violet-400 bg-violet-400/[.05] p-3"><p className="text-sm text-slate-200">Fast deterministic draft analysis is live.</p><p className="mt-1 text-xs leading-5 text-slate-500">Deterministic analysis runs after observed material changes. When autonomous model egress is explicitly authorized, one model review may run; 2⊗3⊗1 consensus is shown only after the full consensus path actually completes.</p></div> : <div className="border-l-2 border-violet-400 bg-violet-400/[.05] p-3">
      <div className="flex flex-wrap items-center gap-2"><span className="text-[10px] font-black uppercase tracking-[.12em] text-violet-200">{omega.status}</span>{omega.recommendation ? <span className="text-xs font-semibold text-cyan-200">{omega.recommendation.name}</span> : null}</div>
      {omega.layer3?.reasons?.length ? <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-300">{omega.layer3.reasons.slice(0, 4).map((reason: string, index: number) => <li key={index}>• {reason}</li>)}</ul> : null}
      {omega.finalRun?.reasons?.length ? <p className="mt-2 text-xs leading-5 text-slate-400">Final run: {omega.finalRun.reasons.join(" · ")}</p> : null}
      {omega.decisionPacket?.unresolved?.length ? <p className="mt-2 text-xs leading-5 text-amber-200/80">Unresolved: {omega.decisionPacket.unresolved.join(" · ")}</p> : null}
    </div>}
    <form onSubmit={submit} className="flex gap-2"><label className="sr-only" htmlFor="draft-omega-question">Ask Omega about the live draft board</label><Input id="draft-omega-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} placeholder="Ask about the live board…" className="h-11 rounded-none border-white/10 bg-black/20 text-sm" /><Button type="submit" aria-label="Ask Omega about the live draft board" disabled={asking} className="h-11 min-w-11 rounded-none bg-violet-400 px-3 text-[#090b12] hover:bg-violet-300"><Sparkles className="h-4 w-4" /></Button></form>
  </div>;
}

export function LiveDraftOmega({ data, state, sourceHealth, transport, omega, omegaRunStatus, onAsk, asking, inDoubt = false, recovery = null, queueStore = null }: { data: any; state: any; sourceHealth: any; transport: string; omega: any; omegaRunStatus: string; onAsk: (question: string) => void; asking: boolean; inDoubt?: boolean; recovery?: any; queueStore?: { read: (draftId: string) => Promise<string[]>; write: (draftId: string, ids: string[]) => void } | null }) {
  const [tab, setTab] = useState<TabName>("Board");
  const [queue, setQueue] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const draftId = state?.draftId ?? data?.primaryDraft?.draftId;

  // The queue is PRIVATE state — a shortlist of the players this operator is
  // targeting. It used to live in localStorage outside the private cache, so it
  // survived logout on a shared device. It now goes through the workspace-scoped
  // private store, which logout clears.
  useEffect(() => {
    if (!draftId || !queueStore) { setQueue([]); return; }
    void queueStore.read(draftId).then(setQueue).catch(() => setQueue([]));
  }, [draftId, queueStore]);

  const toggleQueue = (playerId: string) => setQueue((current) => {
    const next = current.includes(playerId)
      ? current.filter((id) => id !== playerId)
      : [...current, playerId];
    if (draftId && queueStore) void queueStore.write(draftId, next);
    return next;
  });

  if (!state) return <div className="space-y-3"><div className="flex items-center gap-2"><ListOrdered className="h-5 w-5 text-cyan-300" /><h2 className="text-xl font-bold">Draft</h2></div><CapabilityNotice>{sourceHealth?.message ?? "No Sleeper draft is currently available for the selected league."}</CapabilityNotice></div>;

  const slotEvidence = describeSlotEvidence(state);
  const progress = describeDraftProgress(state);
  const userOnClock = slotEvidence.clockClaimsAllowed && state.userOnClock;
  const userPicksAway = slotEvidence.clockClaimsAllowed ? state.userPicksAway : null;
  const decision = deriveOnClockDecision(state, omega);
  const queuedCandidates = queue.map((id) => state.candidates.find((candidate: any) => candidate.playerId === id)).filter(Boolean);
  const myPicks = state.picks.filter((pick: any) => state.myRosterId != null && String(pick.rosterId) === String(state.myRosterId));
  const liveFeed = [...state.picks].reverse().slice(0, 20);
  const tabs: TabName[] = ["Board", "Players", "Queue", "My Team", "Ω Live"];

  return <div className="-m-4 md:-m-5 xl:-m-7">
    <div className="sticky top-0 z-10 border-b border-white/10 bg-[#0b1019]/95 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div><div className="flex flex-wrap items-center gap-2"><Radio className="h-4 w-4 text-cyan-300" /><h2 className="text-base font-black tracking-tight text-white">{progress.complete ? "DRAFT COMPLETE" : state.status === "drafting" || state.status === "pre_draft" ? "LIVE DRAFT Ω" : "Draft"}</h2><span className={`border px-2 py-0.5 text-[9px] font-black uppercase tracking-[.12em] ${transportTone(transport)}`}>{transport}</span><span className={`border px-2 py-0.5 text-[9px] font-black uppercase tracking-[.12em] ${slotEvidenceTone(slotEvidence.severity)}`}>{slotEvidence.label}</span></div><p className="mt-1 text-[10px] text-slate-500">{progress.label} · state v{state.stateVersion}</p></div>
        <div className="flex items-center gap-2 text-xs"><Clock className="h-3.5 w-3.5 text-slate-500" /><span className="text-slate-300">{progress.clockLabel ?? (userOnClock ? "YOU ARE ON THE CLOCK" : userPicksAway != null ? `Your pick in ${userPicksAway}` : slotEvidence.clockClaimsAllowed ? "Draft state synced" : "Clock claim withheld")}</span>{!progress.complete && state.pickTimerSeconds ? <span className="text-slate-600">· {state.pickTimerSeconds}s league clock</span> : null}</div>
      </div>
      {inDoubt ? <div className="flex items-start gap-2 border-y border-rose-400/25 bg-rose-400/[.07] px-4 py-2.5 text-xs leading-5 text-rose-100">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
        <span><strong>Board unverified.</strong> Sleeper returned a conflicting pick history, so this board is the
        last state confirmed before the conflict — it is being held, not updated, while two independent readings
        confirm what actually happened. Ω analysis is suspended until then.</span>
      </div> : null}
      {recovery ? <div className="flex items-start gap-2 border-y border-amber-300/20 bg-amber-300/[.05] px-4 py-2.5 text-xs leading-5 text-amber-100/85">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
        <span><strong>Provider correction confirmed.</strong> Two independent readings agreed that Sleeper revised
        earlier picks. The corrected board was adopted as an explicit recovery, not as an ordinary update.</span>
      </div> : null}
      <div className="flex overflow-x-auto border-t border-white/[.06]">{tabs.map((name) => <button key={name} onClick={() => setTab(name)} className={`min-h-11 min-w-max border-b-2 px-4 py-2 text-xs font-semibold ${tab === name ? "border-cyan-300 text-cyan-200" : "border-transparent text-slate-500 hover:text-slate-200"}`}>{name}</button>)}</div>
    </div>

    {sourceHealth?.status === "DEGRADED" || transport === "STALE" || transport === "OFFLINE" ? <CapabilityNotice>{transport === "OFFLINE" ? <><WifiOff className="mr-1 inline h-3.5 w-3.5" />This device is offline, so <strong>nothing is observing the draft</strong> — there is no server-side runtime continuing in the background. The board below is the last state this tab verified, and it will not advance until the connection returns.</> : sourceHealth?.message ?? "Reconnecting to Sleeper; the board below is the last verified state."}</CapabilityNotice> : null}

    {userOnClock ? <div className="border-b border-cyan-300/25 bg-cyan-300/[.07] p-4">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"><div><p className="text-[10px] font-black uppercase tracking-[.16em] text-cyan-300">{decision.label}</p>{decision.player ? <div className="mt-1 flex items-center gap-2"><Position value={decision.player.position} /><p className="text-lg font-black text-white">{decision.player.name}</p><span className="text-xs text-slate-500">{decision.player.team ?? ""}</span></div> : <p className="mt-1 text-sm text-amber-200">No verified candidate is available.</p>}<p className="mt-1 text-xs text-slate-400">{decision.explanation}</p></div><Button onClick={openSleeper} className="h-11 rounded-none bg-cyan-300 font-black text-[#071017] hover:bg-cyan-200">OPEN DRAFT IN SLEEPER <ExternalLink className="ml-2 h-4 w-4" /></Button></div>
    </div> : userPicksAway != null && userPicksAway <= 3 ? <div className="flex items-center justify-between border-b border-violet-400/20 bg-violet-400/[.05] px-4 py-2.5 text-xs"><span className="font-semibold text-violet-100">Pre-commit mode · {userPicksAway} pick{userPicksAway === 1 ? "" : "s"} away</span><span className="text-slate-500">Ω is preparing the current branch.</span></div> : null}

    <div className="min-h-[420px]">
      {tab === "Board" ? <DraftBoard state={state} /> : null}
      {tab === "Players" ? <div><div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-[10px] uppercase tracking-[.12em] text-slate-500"><span>Available players</span><span>Verified source signals only</span></div>{state.candidates.slice(0, 60).map((candidate: any) => <CandidateRow key={candidate.playerId} candidate={candidate} queued={queue.includes(candidate.playerId)} onQueue={() => toggleQueue(candidate.playerId)} highlighted={omega?.recommendation?.playerId === candidate.playerId} />)}</div> : null}
      {tab === "Queue" ? <div>{queuedCandidates.length ? queuedCandidates.map((candidate: any) => <CandidateRow key={candidate.playerId} candidate={candidate} queued onQueue={() => toggleQueue(candidate.playerId)} />) : <div className="p-6 text-center text-sm text-slate-500">Your Fantasy Edge queue is empty. Add players from the Players tab; it stays on this device while this open page observes the draft.</div>}</div> : null}
      {tab === "My Team" ? <div>{myPicks.length ? myPicks.map((pick: any) => <div key={pick.pickNo} className="flex items-center gap-3 border-b border-white/[.07] px-3 py-3"><Position value={pick.position} /><div><p className="text-sm font-semibold">{pick.playerName}</p><p className="text-[10px] text-slate-500">Pick {pick.pickNo} · {pick.team ?? ""}</p></div></div>) : <div className="p-6 text-center text-sm text-slate-500"><Users className="mx-auto mb-2 h-5 w-5" />No picks for your resolved roster have been observed yet.</div>}</div> : null}
      {tab === "Ω Live" ? <div className="grid md:grid-cols-[.9fr_1.1fr]"><div className="border-b border-white/10 md:border-b-0 md:border-r"><div className="flex items-center gap-2 border-b border-white/10 px-3 py-2"><ListOrdered className="h-3.5 w-3.5 text-cyan-300" /><span className="text-[10px] font-black uppercase tracking-[.12em] text-slate-400">Live Feed · Sleeper facts</span></div>{liveFeed.length ? liveFeed.map((pick: any) => <div key={pick.pickNo} className="border-b border-white/[.06] px-3 py-2 text-xs"><span className="text-slate-600">{pick.pickNo}</span><span className="ml-2 text-slate-200">{pick.playerName}</span><span className="ml-2 text-slate-500">{pick.position} {pick.team ?? ""}</span></div>) : <p className="p-4 text-xs text-slate-500">No picks observed yet.</p>}</div>{progress.complete ? <div className="p-3"><CapabilityNotice>The draft is complete. Ω recommendations are closed for this board; the feed remains available as observed history.</CapabilityNotice></div> : inDoubt ? <div className="p-3"><CapabilityNotice>Ω analysis is suspended while the board is unverified. No reasoning is offered over a disputed pick history.</CapabilityNotice></div> : <OmegaPanel omega={omega} omegaRunStatus={omegaRunStatus} state={state} question={question} setQuestion={setQuestion} onAsk={onAsk} asking={asking} />}</div> : null}
    </div>

    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#090e16] px-3 py-2 text-[10px] text-slate-600"><span>Draft source: Sleeper read-only · state hash {String(state.stateHash).slice(0, 10)}…</span><button onClick={openSleeper} className="flex min-h-11 items-center gap-1 px-2 font-bold text-cyan-300">Sleeper companion <ExternalLink className="h-3 w-3" /></button></div>
  </div>;
}

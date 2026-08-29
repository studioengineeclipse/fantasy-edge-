import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertTriangle,
  ChartNoAxesCombined,
  CircleDot,
  Gauge,
  Home,
  ListOrdered,
  MessageCircle,
  RefreshCw,
  Sparkles,
  Swords,
  Users,
  WalletCards,
} from "lucide-react";
import { FormEvent, useState } from "react";

export type RouteName = "Ω Home" | "Edge" | "Matchup" | "Players" | "Draft" | "Waivers" | "Trades" | "Ask Ω";
export type DashboardData = {
  preferences?: { sleeperUsername?: string | null; selectedSeason?: string | null };
  selectedLeague?: { sleeperLeagueId: string; name: string; season: string; status: string; lastSyncedAt: Date | string | null };
  rosterSnapshots: Array<{ rosterId: number; ownerId: string | null; playerIds: string[]; starterIds: string[]; record: { wins: number | null; losses: number | null; pointsFor: number | null } }>;
  matchups: Array<{ rosterId: number; matchupId: number | null; points: number | null; starters: string[]; playerIds: string[] }>;
  transactions: Array<{ transactionId: string; type: string; status: string; createdAt: number | null; waiverBid: number | null; adds: string[]; drops: string[] }>;
  players: Array<{ playerId: string; name: string; position: string | null; team: string | null; injuryStatus: string | null; status: string | null }>;
  latestSync?: { status: "running" | "completed" | "failed"; completedAt?: Date | string | null; recordsFetched?: number };
};
export type AskResult = { answer: string; confidence: string; unresolved: string[]; classification: "CONTEXTUAL_INFERENCE"; recommendation: null; stateTimestamp: Date | string | null };
export type IntelligenceData = {
  sync: { status: string; lastSyncedAt: Date | string | null; recordsFetched: number };
  edge: {
    label: string;
    recommendation: null;
    rationale: string;
    signals: Array<{ type: string; value: number | null; unit: string; classification: string }>;
  };
  matchup: {
    label: string;
    matchups: Array<{ rosterId: number; matchupId: number | null; points: number | null }>;
    myRosterId: number | null;
    opponentRosterId: number | null;
    myPoints: number | null;
    opponentPoints: number | null;
    scoreDifferential: number | null;
    winProbability: null;
    rationale: string;
  };
  players: {
    label: string;
    myRosterId: number | null;
    rosters: Array<{
      rosterId: number;
      playerIds: string[];
      starterIds: string[];
      playerCount: number;
      starterCount: number;
      record: { wins: number | null; losses: number | null; pointsFor: number | null };
    }>;
    rationale: string;
  };
  waivers: {
    label: string;
    recentTransactions: Array<{ transactionId: string; type: string; status: string; waiverBid: number | null }>;
    market: { sampleSize: number; medianBid: number; averageBid: number; maxBid: number; minBid: number } | null;
    recommendation: null;
    rationale: string;
  };
  trades: {
    label: string;
    recentTrades: Array<{ transactionId: string; status: string; createdAt: number | null; adds: string[]; drops: string[] }>;
    recommendation: null;
    rationale: string;
  };
};

export const NAV: Array<{ name: RouteName; icon: typeof Home }> = [
  { name: "Ω Home", icon: Home },
  { name: "Edge", icon: Gauge },
  { name: "Matchup", icon: Swords },
  { name: "Players", icon: Users },
  { name: "Draft", icon: ListOrdered },
  { name: "Waivers", icon: WalletCards },
  { name: "Trades", icon: ChartNoAxesCombined },
  { name: "Ask Ω", icon: MessageCircle },
];

// Freshness and completeness are rendered as two separate badges on purpose.
// One says how current the last verified observation is; the other says how much
// of it we actually saw. Collapsing them into a single indicator is what let a
// fresh-but-incomplete result read as fully LIVE.
export function FreshnessBadge({ state, stamp, completeness }: {
  state: "LIVE" | "STALE" | "OFFLINE";
  stamp?: Date | string | null;
  completeness?: "COMPLETE" | "PARTIAL" | "UNAVAILABLE" | "UNKNOWN";
}) {
  const tone = state === "LIVE"
    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
    : state === "STALE"
      ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
      : "border-slate-400/30 bg-slate-400/10 text-slate-300";
  const completenessTone = completeness === "PARTIAL"
    ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
    : "border-rose-400/30 bg-rose-400/10 text-rose-300";
  return <div className="inline-flex items-center gap-1.5">
    <div className={`inline-flex items-center gap-2 border px-2.5 py-1 text-[10px] font-black tracking-[.13em] ${tone}`}>
      <CircleDot className="h-3 w-3" />{state}
      <span className="hidden font-medium tracking-normal opacity-70 xl:inline">{stamp ? new Date(stamp).toLocaleString() : "No full sync"}</span>
    </div>
    {completeness && completeness !== "COMPLETE" && completeness !== "UNKNOWN"
      ? <div className={`inline-flex items-center gap-1 border px-2 py-1 text-[10px] font-black tracking-[.13em] ${completenessTone}`}>
          <AlertTriangle className="h-3 w-3" />{completeness === "PARTIAL" ? "PARTIAL EVIDENCE" : "NO EVIDENCE"}
        </div>
      : null}
  </div>;
}

/**
 * Renders a section whose source could not be read. Deliberately distinct from
 * the "observed nothing" copy: "we did not find out" and "there is nothing" are
 * different claims, and only one of them is ever safe to assert.
 */
export function SourceUnavailable({ source, evidence }: { source: string; evidence?: any }) {
  const detail = evidence?.sources?.[source];
  const reason = detail?.blockedBy
    ? `not attempted — blocked by ${detail.blockedBy}`
    : detail?.reasonCode
      ? `unavailable — ${String(detail.reasonCode).toLowerCase().replaceAll("_", " ")}`
      : "unavailable";
  return <div className="flex gap-2 border-y border-rose-300/15 bg-rose-300/[.04] px-3 py-2 text-xs leading-5 text-rose-100/80">
    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
    <span>The <strong>{source}</strong> source is {reason}. This is not a report that there is no
    activity — it means this workspace could not observe it, so nothing is claimed either way.</span>
  </div>;
}

/** True when a named source was not observed on the latest attempt. */
function sourceMissing(evidence: any, source: string) {
  const status = evidence?.sources?.[source]?.status;
  return status === "UNAVAILABLE" || status === "NOT_ATTEMPTED";
}

export function SideNav({ route, setRoute, draftLive = false }: { route: RouteName; setRoute: (route: RouteName) => void; draftLive?: boolean }) {
  return <nav className="space-y-1">{NAV.map((item) => {
    const Icon = item.icon;
    const liveDraft = item.name === "Draft" && draftLive;
    const label = liveDraft ? "● LIVE DRAFT Ω" : item.name;
    return <button key={item.name} onClick={() => setRoute(item.name)} className={`flex h-10 w-full items-center gap-3 border-l-2 px-3 text-left text-sm transition ${route === item.name ? "border-cyan-300 bg-white/[.06] text-white" : liveDraft ? "border-transparent text-cyan-300 hover:bg-cyan-300/[.05]" : "border-transparent text-slate-400 hover:bg-white/[.04] hover:text-white"}`}>
      <Icon className="h-4 w-4" />{label}
    </button>;
  })}</nav>;
}

function Head({ title, detail, meta }: { title: string; detail?: string; meta?: string }) {
  return <header className="flex flex-wrap items-end justify-between gap-2 border-b border-white/10 pb-3">
    <div><h2 className="text-xl font-black tracking-tight text-white">{title}</h2>{detail ? <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-400">{detail}</p> : null}</div>
    {meta ? <p className="text-[10px] font-bold uppercase tracking-[.12em] text-cyan-300">{meta}</p> : null}
  </header>;
}

function CapabilityStrip({ text, amber = true }: { text: string; amber?: boolean }) {
  return <div className={`flex gap-2 border-y px-3 py-2 text-xs leading-5 ${amber ? "border-amber-300/15 bg-amber-300/[.04] text-amber-100/80" : "border-violet-300/15 bg-violet-300/[.04] text-violet-100/80"}`}>
    <AlertTriangle className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${amber ? "text-amber-300" : "text-violet-300"}`} />
    <span>{text}</span>
  </div>;
}

function Metric({ label, value, detail, accent = false }: { label: string; value: string; detail?: string; accent?: boolean }) {
  return <div className="border-b border-white/[.07] px-3 py-2.5">
    <p className="text-[9px] font-black uppercase tracking-[.13em] text-slate-600">{label}</p>
    <p className={`mt-0.5 text-sm font-semibold ${accent ? "text-cyan-200" : "text-white"}`}>{value}</p>
    {detail ? <p className="text-[10px] text-slate-500">{detail}</p> : null}
  </div>;
}

function TransactionRows({ rows }: { rows: DashboardData["transactions"] }) {
  if (!rows.length) return <p className="px-3 py-5 text-center text-xs text-slate-600">No stored transaction activity for this state.</p>;
  return <div>{rows.slice(0, 12).map((tx) => <div key={tx.transactionId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 border-b border-white/[.06] px-3 py-2.5 text-xs">
    <div><p className="font-semibold capitalize text-slate-200">{tx.type.replaceAll("_", " ")}</p><p className="mt-0.5 text-[10px] text-slate-600">{tx.status} · +{tx.adds.length} / −{tx.drops.length}</p></div>
    {tx.waiverBid != null ? <span className="font-bold text-amber-200">FAAB {tx.waiverBid}</span> : <span className="text-slate-600">—</span>}
  </div>)}</div>;
}

function signalLabel(type: string) {
  return type.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatSignalValue(value: number | null, unit: string) {
  if (value == null) return "—";
  if (unit === "points") return `${value > 0 ? "+" : ""}${value} pts`;
  if (unit === "faab") return `FAAB ${value}`;
  if (unit === "bench_players") return `${value} bench`;
  return String(value);
}

export function RoutePanel({ route, data, intelligence, askResult, onAsk, asking }: { route: RouteName; data: DashboardData; intelligence: IntelligenceData | null; askResult: AskResult | null; onAsk: (question: string) => void; asking: boolean }) {
  // Evidence for the latest attempt. Where a source was not observed, its panel
  // says so instead of rendering an empty state that would read as "nothing
  // happened".
  const evidence = (intelligence as any)?.evidence ?? (data as any)?.evidence;
  const myRoster = intelligence?.players.rosters.find((roster) => roster.rosterId === intelligence.players.myRosterId) ?? null;
  const firstRoster = myRoster ?? intelligence?.players.rosters[0] ?? null;
  const myPlayerIds = new Set(myRoster?.playerIds ?? []);
  const myPlayerRows = data.players.filter((player) => myPlayerIds.has(player.playerId));

  if (route === "Ω Home") return <div className="space-y-3">
    <Head title={data.selectedLeague?.name ?? "Awaiting league state"} detail="Sleeper-native facts stay separate from projections and model inference." meta="B1μ Ω" />
    <div className="grid border border-white/10 sm:grid-cols-3">
      <Metric label="League" value={data.selectedLeague?.status ?? "Not synced"} detail={data.selectedLeague?.season} />
      <Metric label="Your roster" value={firstRoster ? `${firstRoster.playerCount} players` : "Unavailable"} detail={firstRoster ? `${firstRoster.starterCount} starters` : undefined} />
      <Metric label="Latest activity" value={data.transactions[0]?.type?.replaceAll("_", " ") ?? "None stored"} detail={`${data.latestSync?.recordsFetched ?? 0} records in last sync`} />
    </div>
    <CapabilityStrip text="Projection/value evidence remains provider-limited, but observed matchup, roster, FAAB-market, transaction, and LIVE DRAFT Ω intelligence now runs independently from those missing inputs." />
  </div>;

  if (route === "Edge") return <div className="space-y-3">
    <Head title="Edge" detail="Observed leverage is separated from player-level recommendations so live facts remain useful without fake projections." meta={intelligence?.edge.label ?? "provider-limited"} />
    {(intelligence?.edge.signals ?? []).length ? <div className="border border-white/10">{intelligence!.edge.signals.map((signal, index) => <div key={`${signal.type}-${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center border-b border-white/[.06] px-3 py-2.5 text-xs">
      <div><p className="font-semibold text-slate-200">{signalLabel(signal.type)}</p><p className="mt-0.5 text-[10px] uppercase tracking-[.08em] text-slate-600">{signal.classification}</p></div>
      <span className="font-black text-cyan-200">{formatSignalValue(signal.value, signal.unit)}</span>
    </div>)}</div> : <CapabilityStrip text={intelligence?.edge.rationale ?? "No validated observed edge signals are available yet."} />}
    {intelligence?.edge.signals?.length ? <CapabilityStrip amber={false} text={intelligence.edge.rationale} /> : null}
  </div>;

  if (route === "Matchup") return <div className="space-y-3">
    <Head title="Matchup" detail={intelligence?.matchup.rationale ?? "Observed matchup state from the latest protected sync."} meta={intelligence?.matchup.label ?? "provider-limited"} />
    {intelligence?.matchup.myRosterId != null ? <div className="grid border border-white/10 sm:grid-cols-3">
      <Metric label="Your score" value={intelligence.matchup.myPoints == null ? "Unknown" : String(intelligence.matchup.myPoints)} detail={`Roster ${intelligence.matchup.myRosterId}`} />
      <Metric label="Opponent" value={intelligence.matchup.opponentPoints == null ? "Unknown" : String(intelligence.matchup.opponentPoints)} detail={intelligence.matchup.opponentRosterId == null ? undefined : `Roster ${intelligence.matchup.opponentRosterId}`} />
      <Metric label="Observed differential" value={intelligence.matchup.scoreDifferential == null ? "Unknown" : `${intelligence.matchup.scoreDifferential > 0 ? "+" : ""}${intelligence.matchup.scoreDifferential}`} detail="Not a win probability" accent />
    </div> : null}
    {sourceMissing(evidence, "matchups")
      ? <SourceUnavailable source="matchups" evidence={evidence} />
      : <div className="border border-white/10">{(intelligence?.matchup.matchups ?? []).length ? (intelligence?.matchup.matchups ?? []).slice(0, 16).map((item, index) => <div key={`${item.rosterId}-${index}`} className={`flex items-center justify-between border-b border-white/[.06] px-3 py-2.5 text-xs ${item.rosterId === intelligence?.matchup.myRosterId ? "bg-cyan-300/[.05]" : ""}`}>
        <span className="text-slate-300">Roster {item.rosterId} · Matchup {item.matchupId ?? "—"}</span><span className="font-bold text-cyan-200">{item.points ?? "Unknown"} pts</span>
      </div>) : <CapabilityStrip text={intelligence?.matchup.rationale ?? "No current matchup record is available for this league state."} />}</div>}
  </div>;

  if (route === "Players") return <div className="space-y-3">
    <Head title="Players" detail="Sleeper player identity, position, NFL team, and reported status for your current roster. Projection/value scoring remains separately evidence-gated." meta={intelligence?.players.label ?? "roster state"} />
    {myPlayerRows.length ? <div className="divide-y divide-white/[.06] border border-white/10">{myPlayerRows.map((player) => <div key={player.playerId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2.5">
      <div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-100">{player.name}</p><p className="mt-0.5 text-[10px] uppercase tracking-[.1em] text-slate-500">{player.position ?? "—"} · {player.team ?? "FA"}</p></div>
      <div className="text-right"><p className={`text-[10px] font-bold ${player.injuryStatus ? "text-amber-300" : "text-cyan-300"}`}>{player.injuryStatus ?? player.status ?? "Available"}</p><p className="mt-0.5 text-[9px] text-slate-600">Sleeper status</p></div>
    </div>)}</div> : <CapabilityStrip amber={false} text="Player identity cache has not populated for the current roster yet. Roster IDs remain preserved and will enrich on the next successful Sleeper player refresh." />}
    <div className="overflow-x-auto border border-white/10"><table className="w-full min-w-[520px] text-xs">
      <thead className="bg-[#090e16] text-left text-[9px] uppercase tracking-[.13em] text-slate-500"><tr><th className="p-2.5">Roster</th><th className="p-2.5">Players</th><th className="p-2.5">Starters</th><th className="p-2.5">Bench</th><th className="p-2.5">Record</th></tr></thead>
      <tbody>{(intelligence?.players.rosters ?? []).slice(0, 16).map((item) => <tr key={item.rosterId} className={`border-t border-white/[.06] ${item.rosterId === intelligence?.players.myRosterId ? "bg-cyan-300/[.05]" : ""}`}><td className="p-2.5 font-semibold">{item.rosterId === intelligence?.players.myRosterId ? "You · " : ""}{item.rosterId}</td><td className="p-2.5 text-slate-400">{item.playerCount}</td><td className="p-2.5 text-cyan-200">{item.starterCount}</td><td className="p-2.5 text-slate-400">{Math.max(0, item.playerCount - item.starterCount)}</td><td className="p-2.5">{item.record.wins ?? "?"}-{item.record.losses ?? "?"}</td></tr>)}</tbody>
    </table></div>
  </div>;

  // Corrected: this deployment has NO server-side draft runtime. The recovered
  // Manus architecture ran an always-on process; here the deterministic engine
  // runs in this browser tab against a stateless proxy. Claiming otherwise would
  // tell the operator their draft is being watched when it is not.
  if (route === "Draft") return <div className="space-y-3"><Head title="Draft" detail="LIVE DRAFT Ω runs in this browser, polling Sleeper directly." meta="browser runtime" /><CapabilityStrip text="Draft observation happens in this tab. If it is closed or the device goes offline, nothing is observing the draft — there is no server-side runtime continuing in the background." /></div>;

  if (route === "Waivers") return <div className="space-y-3">
    <Head title="Waivers" detail="Real league waiver activity and FAAB market behavior are calculated from completed Sleeper transactions." meta={intelligence?.waivers.label ?? "transactions"} />
    {intelligence?.waivers.market ? <div className="grid border border-white/10 grid-cols-2 sm:grid-cols-4"><Metric label="Observed bids" value={String(intelligence.waivers.market.sampleSize)} /><Metric label="Median FAAB" value={String(intelligence.waivers.market.medianBid)} accent /><Metric label="Average FAAB" value={String(intelligence.waivers.market.averageBid)} /><Metric label="Observed range" value={`${intelligence.waivers.market.minBid}–${intelligence.waivers.market.maxBid}`} /></div> : null}
    <CapabilityStrip amber={false} text={intelligence?.waivers.rationale ?? "No completed FAAB history is currently stored."} />
    {sourceMissing(evidence, "transactions")
      ? <SourceUnavailable source="transactions" evidence={evidence} />
      : <div className="border border-white/10"><TransactionRows rows={data.transactions} /></div>}
  </div>;

  if (route === "Trades") return <div className="space-y-3">
    <Head title="Trades" detail="Observed trade activity is live now; bilateral player valuation remains blocked until replacement/value evidence is validated." meta={intelligence?.trades.label ?? "provider-limited"} />
    {sourceMissing(evidence, "transactions")
      ? <SourceUnavailable source="transactions" evidence={evidence} />
      : (intelligence?.trades.recentTrades ?? []).length ? <div className="border border-white/10">{intelligence!.trades.recentTrades.map((trade) => <div key={trade.transactionId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-white/[.06] px-3 py-2.5 text-xs"><div><p className="font-semibold text-slate-200">Trade {trade.transactionId}</p><p className="mt-0.5 text-[10px] text-slate-600">{trade.status}</p></div><span className="font-bold text-cyan-200">+{trade.adds.length} / −{trade.drops.length}</span></div>)}</div> : <CapabilityStrip text={intelligence?.trades.rationale ?? "No recent observed trade activity is stored."} />}
    {intelligence?.trades.recentTrades?.length ? <CapabilityStrip amber={false} text={intelligence.trades.rationale} /> : null}
  </div>;

  return <AskPanel result={askResult} onAsk={onAsk} asking={asking} />;
}

function AskPanel({ result, onAsk, asking }: { result: AskResult | null; onAsk: (question: string) => void; asking: boolean }) {
  const [question, setQuestion] = useState("");
  const submit = (event: FormEvent) => { event.preventDefault(); if (question.trim()) onAsk(question.trim()); };
  return <div className="space-y-3">
    <Head title="Ask Ω" detail="State-bound contextual synthesis. During an active draft, use Draft → Ω Live for current-pick reasoning." meta="server AI" />
    <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row"><Textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} placeholder="Ask about the stored league state…" className="min-h-24 flex-1 rounded-none border-white/15 bg-black/20" /><Button disabled={asking} type="submit" className="h-10 rounded-none bg-[#72e0ff] font-bold text-[#071017] hover:bg-[#9eeaff]">{asking ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}Ask Ω</Button></form>
    {result ? <section className="border-l-2 border-violet-400 bg-violet-400/[.05] p-3"><p className="text-[9px] font-black tracking-[.13em] text-violet-200">{result.classification} · {result.confidence}</p><p className="mt-2 text-sm leading-6 text-white">{result.answer}</p><p className="mt-2 text-xs text-slate-500">Unresolved: {result.unresolved.join(" · ") || "none returned"}</p></section> : <CapabilityStrip amber={false} text="Ask Ω can synthesize only the verified context supplied to it. It does not create missing projections, values, bids, or Sleeper actions." />}
  </div>;
}

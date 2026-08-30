export type DraftCandidate = { playerId: string; name: string; position: string; team: string | null; injuryStatus: string | null; searchRank: number | null; needTier: 'REQUIRED' | 'DEPTH'; sourceSignal: string };
export type DraftPickSummary = { pickNo: number | null; round: number | null; draftSlot: number | null; rosterId: number | null; playerId: string; playerName: string; position: string | null; team: string | null; pickedBy: string | null };
export type LiveDraftState = {
  draftId: string; leagueId: string | null; season: string | null; type: string; status: string; startTime: number | null;
  teams: number; rounds: number; pickTimerSeconds: number | null; currentPickNo: number; currentRound: number; draftCompleted: boolean; onClockDraftSlot: number | null;
  userDraftSlot: number | null; slotEvidenceState: 'UNKNOWN' | 'MAPPING_OBSERVED' | 'PROVISIONAL' | 'CORROBORATED' | 'CONFLICTED'; myRosterId: number | null; userOnClock: boolean; userPicksAway: number | null; picks: DraftPickSummary[];
  tradedPicks: unknown[]; candidates: DraftCandidate[]; phase: 'SCHEDULED' | 'ARMED' | 'LIVE' | 'USER_APPROACHING_CLOCK' | 'USER_ON_CLOCK' | 'DRAFT_COMPLETE';
  stateVersion: number; sequence: number; observedAt: string; semanticHash: string; stateHash: string; materiality: string[];
};
export function sha256(value: unknown): string;
export function draftPickContentHash(pick: any): string;
export function createDraftSemanticIdentity(state: LiveDraftState | null, workspace?: string | { userId: string; leagueId: string | null } | null): { workspace: string | null; draftId: string | null; sequence: number; semanticHash: string | null } | null;
export class DraftPickIntegrityError extends Error { constructor(message: string, details?: Record<string, unknown>); code: 'DRAFT_PICK_INTEGRITY'; details: Record<string, unknown> }
export function validateDraftPickSequence(picks: any[], totalPicks?: number | null, expectedDraftId?: string | null): any[];
export const SLOT_EVIDENCE_STATE: Readonly<{ UNKNOWN: 'UNKNOWN'; MAPPING_OBSERVED: 'MAPPING_OBSERVED'; PROVISIONAL: 'PROVISIONAL'; CORROBORATED: 'CORROBORATED'; CONFLICTED: 'CONFLICTED' }>;
export function classifyDraftSlotEvidence(input: { draft: any; sleeperUserId?: string | null; userRosterId?: number | string | null; userRosterStatus?: string | null }): { state: LiveDraftState['slotEvidenceState']; slot: number | null; directSlot: number | null; mappingSlot: number | null };
export function draftSlotForPick(pickNo: number, teams: number, type?: string): number | null;
export function createDraftState(input: { draft: any; picks: any[]; tradedPicks?: any[]; playerMap?: Record<string, any>; sleeperUserId?: string | null; userRosterId?: number | string | null; userRosterStatus?: string | null; expectedDraftId?: string | null; expectedLeagueId?: string | null; previousState?: LiveDraftState | null }): LiveDraftState;
export function reconcileDraftPicks(previousPicks: any[], nextPicks: any[], input: { draftId: string; baseStateVersion: number; preStateHash: string }): { events: any[] };
export function resumeDraftStream(input: { events: any[]; cursor: { sequence: number; stateVersion: number; stateHash: string } | null; currentState: { stateVersion: number; stateHash: string } }): { mode: 'snapshot' } | { mode: 'events'; events: any[] };
export function pollIntervalForDraft(input: { status: string; userOnClock: boolean; userPicksAway: number | null }): number;

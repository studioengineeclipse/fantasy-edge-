export type StateConflictCode =
  | "LEAGUE_MISMATCH"
  | "BASE_VERSION_MISMATCH"
  | "SEQUENCE_MISMATCH"
  | "PRIOR_CHECKSUM_MISMATCH"
  | "TARGET_VERSION_MISMATCH"
  | "NEW_CHECKSUM_MISMATCH";

export class StateConflictError extends Error {
  readonly code: StateConflictCode;

  constructor(code: StateConflictCode, message: string) {
    super(message);
    this.name = "StateConflictError";
    this.code = code;
  }
}

export interface LeagueRuntimeState {
  leagueId: string;
  stateVersion: number;
  lastSequence: number;
  lastObservedAt: string | null;
  appliedEventIds: string[];
  checksum: string;
}

export interface LeagueStatePatch {
  lastObservedAt?: string | null;
}

export interface StateDelta {
  leagueId: string;
  eventId: string;
  sequence: number;
  baseVersion: number;
  targetVersion: number;
  priorChecksum: string;
  patch: LeagueStatePatch;
  newChecksum: string;
}

function canonicalPayload(state: Omit<LeagueRuntimeState, "checksum">): string {
  return JSON.stringify({
    appliedEventIds: state.appliedEventIds,
    lastObservedAt: state.lastObservedAt,
    lastSequence: state.lastSequence,
    leagueId: state.leagueId,
    stateVersion: state.stateVersion,
  });
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

async function withChecksum(state: Omit<LeagueRuntimeState, "checksum">): Promise<LeagueRuntimeState> {
  return { ...state, checksum: await sha256(canonicalPayload(state)) };
}

export async function initializeLeagueState(leagueId: string): Promise<LeagueRuntimeState> {
  if (!leagueId) throw new TypeError("leagueId must be non-empty");
  return withChecksum({
    leagueId,
    stateVersion: 0,
    lastSequence: 0,
    lastObservedAt: null,
    appliedEventIds: [],
  });
}

function nextStateWithoutChecksum(state: LeagueRuntimeState, delta: Omit<StateDelta, "newChecksum">): Omit<LeagueRuntimeState, "checksum"> {
  return {
    leagueId: state.leagueId,
    stateVersion: delta.targetVersion,
    lastSequence: delta.sequence,
    lastObservedAt: delta.patch.lastObservedAt === undefined ? state.lastObservedAt : delta.patch.lastObservedAt,
    appliedEventIds: [...state.appliedEventIds, delta.eventId],
  };
}

export async function createDelta(
  state: LeagueRuntimeState,
  input: { eventId: string; patch: LeagueStatePatch },
): Promise<StateDelta> {
  if (!input.eventId) throw new TypeError("eventId must be non-empty");
  const draft = {
    leagueId: state.leagueId,
    eventId: input.eventId,
    sequence: state.lastSequence + 1,
    baseVersion: state.stateVersion,
    targetVersion: state.stateVersion + 1,
    priorChecksum: state.checksum,
    patch: { ...input.patch },
  } satisfies Omit<StateDelta, "newChecksum">;
  const next = nextStateWithoutChecksum(state, draft);
  return { ...draft, newChecksum: await sha256(canonicalPayload(next)) };
}

export async function applyDelta(state: LeagueRuntimeState, delta: StateDelta): Promise<LeagueRuntimeState> {
  if (state.appliedEventIds.includes(delta.eventId)) return state;
  if (delta.leagueId !== state.leagueId) {
    throw new StateConflictError("LEAGUE_MISMATCH", "delta league does not match state league");
  }
  if (delta.baseVersion !== state.stateVersion) {
    throw new StateConflictError("BASE_VERSION_MISMATCH", "delta base version does not match current state");
  }
  if (delta.sequence !== state.lastSequence + 1) {
    throw new StateConflictError("SEQUENCE_MISMATCH", "delta sequence is not the next ordered sequence");
  }
  if (delta.priorChecksum !== state.checksum) {
    throw new StateConflictError("PRIOR_CHECKSUM_MISMATCH", "delta prior checksum does not match current state");
  }
  if (delta.targetVersion !== state.stateVersion + 1) {
    throw new StateConflictError("TARGET_VERSION_MISMATCH", "delta target version is not the next state version");
  }

  const next = nextStateWithoutChecksum(state, delta);
  const checksum = await sha256(canonicalPayload(next));
  if (checksum !== delta.newChecksum) {
    throw new StateConflictError("NEW_CHECKSUM_MISMATCH", "delta output checksum does not match reconstructed state");
  }
  return { ...next, checksum };
}

export async function restoreLeagueState(
  snapshot: LeagueRuntimeState,
  deltas: readonly StateDelta[],
): Promise<LeagueRuntimeState> {
  let state = snapshot;
  for (const delta of deltas) state = await applyDelta(state, delta);
  return state;
}

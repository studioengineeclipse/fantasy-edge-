// Recovered from the capsule, then independently hardened for the Draft-Day R1
// state-integrity contract. @b1mu/hash replaces node:crypto so the same engine
// and semantic identities run in both the server and browser.
import { sha256Hex } from '@b1mu/hash';

const CORE_POSITIONS = ['QB', 'RB', 'WR', 'TE'];
const SUPPORTED_DRAFT_TYPES = new Set(['snake', 'linear']);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256(value) {
  return sha256Hex(typeof value === 'string' ? value : canonical(value));
}

function finiteNumber(value, fallback = null) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveInteger(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = finiteNumber(value, null);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function createDraftSemanticIdentity(state, workspace = null) {
  if (!state) return null;
  const workspaceKey = typeof workspace === 'string'
    ? workspace
    : workspace ? `${workspace.userId}:${workspace.leagueId}` : null;
  return {
    workspace: workspaceKey,
    draftId: state.draftId ?? null,
    sequence: Number(state.sequence ?? 0),
    semanticHash: state.semanticHash ?? null,
  };
}

function pickIdentity(pick) {
  return `${pick.draft_id ?? ''}:${finiteNumber(pick.pick_no, 0)}:${pick.player_id ?? ''}`;
}

export function draftPickContentHash(pick) {
  return sha256({
    draft_id: pick.draft_id ?? null,
    pick_no: finiteNumber(pick.pick_no, null),
    round: finiteNumber(pick.round, null),
    draft_slot: finiteNumber(pick.draft_slot, null),
    roster_id: pick.roster_id == null ? null : String(pick.roster_id),
    player_id: pick.player_id == null ? null : String(pick.player_id),
    picked_by: pick.picked_by == null ? null : String(pick.picked_by),
    is_keeper: pick.is_keeper ?? null,
    metadata_position: pick.metadata?.position == null
      ? null
      : String(pick.metadata.position).toUpperCase(),
    metadata_team: pick.metadata?.team == null ? null : String(pick.metadata.team),
  });
}

export class DraftPickIntegrityError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'DraftPickIntegrityError';
    this.code = 'DRAFT_PICK_INTEGRITY';
    this.details = details;
  }
}

/**
 * Validate the authoritative pick grain before deriving any draft state.
 * One pick_no is one row, and the observed history must be the full contiguous
 * prefix 1..n. Sorting is safe only after uniqueness, range and completeness
 * have been established.
 */
export function validateDraftPickSequence(picks, totalPicks = null, expectedDraftId = null, geometry = null) {
  if (!Array.isArray(picks)) {
    throw new DraftPickIntegrityError('Draft picks must be an array');
  }

  const limit = totalPicks == null ? null : finiteNumber(totalPicks, null);
  const draftId = expectedDraftId == null ? null : String(expectedDraftId);
  const teams = positiveInteger(geometry?.teams);
  const draftType = geometry?.draftType == null ? null : String(geometry.draftType);
  const seen = new Set();
  const seenPlayers = new Set();
  const ordered = [];

  for (const pick of picks) {
    const playerId = String(pick?.player_id ?? '').trim();
    if (!playerId || String(pick?.player_id ?? '') !== playerId) {
      throw new DraftPickIntegrityError('Draft pick has no usable player identity', {
        kind: 'INVALID_PLAYER', playerId: playerId || null,
      });
    }
    if (draftId && String(pick?.draft_id ?? '') !== draftId) {
      throw new DraftPickIntegrityError(`Draft pick belongs to a different draft than ${draftId}`, {
        kind: 'DRAFT_MISMATCH', subject: 'pick', expectedDraftId: draftId,
        actualDraftId: pick?.draft_id ?? null,
      });
    }
    if (seenPlayers.has(playerId)) {
      throw new DraftPickIntegrityError(`Player ${playerId} appears more than once in the draft`, {
        kind: 'DUPLICATE_PLAYER', playerId,
      });
    }
    seenPlayers.add(playerId);

    const pickNo = finiteNumber(pick?.pick_no, null);
    if (!Number.isInteger(pickNo) || pickNo < 1 || (limit != null && pickNo > limit)) {
      throw new DraftPickIntegrityError(
        `Draft pick ${pickNo ?? String(pick?.pick_no)} is out of range${limit == null ? '' : ` 1..${limit}`}`,
        { kind: 'OUT_OF_RANGE', pickNo, totalPicks: limit },
      );
    }
    if (seen.has(pickNo)) {
      throw new DraftPickIntegrityError(`Duplicate draft pick ${pickNo}`, {
        kind: 'DUPLICATE', pickNo, totalPicks: limit,
      });
    }

    if (teams != null && draftType != null) {
      const expectedRound = draftRoundForPick(pickNo, teams);
      const actualRound = finiteNumber(pick?.round, null);
      if (!Number.isInteger(actualRound) || actualRound !== expectedRound) {
        throw new DraftPickIntegrityError(
          `Draft pick ${pickNo} reports round ${actualRound ?? String(pick?.round)}; expected ${expectedRound}`,
          { kind: 'ROUND_MISMATCH', pickNo, expected: expectedRound, actual: actualRound },
        );
      }

      const expectedSlot = draftSlotForPick(pickNo, teams, draftType);
      const actualSlot = finiteNumber(pick?.draft_slot, null);
      if (!Number.isInteger(actualSlot) || actualSlot !== expectedSlot) {
        throw new DraftPickIntegrityError(
          `Draft pick ${pickNo} reports draft slot ${actualSlot ?? String(pick?.draft_slot)}; expected ${expectedSlot}`,
          { kind: 'SLOT_MISMATCH', pickNo, expected: expectedSlot, actual: actualSlot },
        );
      }
    }

    seen.add(pickNo);
    ordered.push(pick);
  }

  ordered.sort((a, b) => finiteNumber(a.pick_no, 0) - finiteNumber(b.pick_no, 0));
  for (let index = 0; index < ordered.length; index += 1) {
    const expected = index + 1;
    const actual = finiteNumber(ordered[index].pick_no, 0);
    if (actual !== expected) {
      throw new DraftPickIntegrityError(
        `Draft pick sequence is non-contiguous: missing pick ${expected} before ${actual}`,
        { kind: 'GAP', expected, actual, totalPicks: limit },
      );
    }
  }

  return ordered;
}

function requireDraftGeometry(draft) {
  const teams = positiveInteger(draft?.settings?.teams);
  if (teams == null) {
    throw new DraftPickIntegrityError('Draft settings must declare a positive integer team count', {
      kind: 'INVALID_DRAFT_GEOMETRY', field: 'teams', actual: draft?.settings?.teams ?? null,
    });
  }
  const rounds = positiveInteger(draft?.settings?.rounds);
  if (rounds == null) {
    throw new DraftPickIntegrityError('Draft settings must declare a positive integer round count', {
      kind: 'INVALID_DRAFT_GEOMETRY', field: 'rounds', actual: draft?.settings?.rounds ?? null,
    });
  }
  return { teams, rounds };
}

export const SLOT_EVIDENCE_STATE = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  MAPPING_OBSERVED: 'MAPPING_OBSERVED',
  PROVISIONAL: 'PROVISIONAL',
  CORROBORATED: 'CORROBORATED',
  CONFLICTED: 'CONFLICTED',
});

/**
 * Resolve draft-slot evidence without converting absence into disagreement.
 * A direct draft_order claim and a roster mapping are two concrete sources;
 * one source is provisional, agreement is corroborated, and disagreement is
 * conflicted. A mapping that cannot yet be joined to the user's roster remains
 * visibly unresolved rather than guessed.
 */
export function classifyDraftSlotEvidence({
  draft, sleeperUserId = null, userRosterId = null, userRosterStatus = null,
}) {
  const teams = positiveInteger(draft?.settings?.teams) ?? 0;
  const rawDirect = sleeperUserId ? draft?.draft_order?.[sleeperUserId] : null;
  const hasDirectClaim = rawDirect !== null && rawDirect !== undefined && rawDirect !== '';
  const directSlot = hasDirectClaim ? finiteNumber(rawDirect, null) : null;
  if (hasDirectClaim && (!Number.isInteger(directSlot) || directSlot < 1 || directSlot > teams)) {
    return { state: SLOT_EVIDENCE_STATE.CONFLICTED, slot: null, directSlot, mappingSlot: null };
  }

  const mapping = draft?.slot_to_roster_id;
  const mappingEntries = mapping && typeof mapping === 'object' && !Array.isArray(mapping)
    ? Object.entries(mapping)
    : [];
  const hasMapping = mappingEntries.length > 0;
  if (userRosterStatus === 'AMBIGUOUS') {
    return { state: SLOT_EVIDENCE_STATE.CONFLICTED, slot: null, directSlot, mappingSlot: null };
  }

  const observedRosterId = positiveInteger(userRosterId);
  const rosterKey = observedRosterId == null ? null : String(observedRosterId);
  const matchingSlots = rosterKey == null
    ? []
    : mappingEntries
      .filter(([, rosterId]) => String(rosterId) === rosterKey)
      .map(([slot]) => finiteNumber(slot, null));

  if (matchingSlots.some((slot) => !Number.isInteger(slot) || slot < 1 || slot > teams)
      || matchingSlots.length > 1) {
    return {
      state: SLOT_EVIDENCE_STATE.CONFLICTED,
      slot: null,
      directSlot,
      mappingSlot: matchingSlots[0] ?? null,
    };
  }

  const mappingSlot = matchingSlots[0] ?? null;
  if (directSlot != null && mappingSlot != null) {
    if (directSlot !== mappingSlot) {
      return { state: SLOT_EVIDENCE_STATE.CONFLICTED, slot: null, directSlot, mappingSlot };
    }
    return { state: SLOT_EVIDENCE_STATE.CORROBORATED, slot: directSlot, directSlot, mappingSlot };
  }
  if (directSlot != null || mappingSlot != null) {
    return {
      state: SLOT_EVIDENCE_STATE.PROVISIONAL,
      slot: directSlot ?? mappingSlot,
      directSlot,
      mappingSlot,
    };
  }
  if (hasMapping) {
    return { state: SLOT_EVIDENCE_STATE.MAPPING_OBSERVED, slot: null, directSlot: null, mappingSlot: null };
  }
  return { state: SLOT_EVIDENCE_STATE.UNKNOWN, slot: null, directSlot: null, mappingSlot: null };
}

export function draftSlotForPick(pickNo, teams, type = 'snake') {
  if (!Number.isInteger(pickNo) || pickNo < 1) return null;
  const round = Math.floor((pickNo - 1) / teams) + 1;
  const within = ((pickNo - 1) % teams) + 1;
  return type === 'snake' && round % 2 === 0 ? teams - within + 1 : within;
}

function draftRoundForPick(pickNo, teams) {
  return Math.floor((pickNo - 1) / teams) + 1;
}

function nextUserPickDistance({ currentPickNo, totalPicks, teams, draftType, userSlot }) {
  if (!userSlot) return null;
  for (let pickNo = currentPickNo; pickNo <= totalPicks; pickNo += 1) {
    if (draftSlotForPick(pickNo, teams, draftType) === userSlot) return pickNo - currentPickNo;
  }
  return null;
}

function playerName(player, playerId) {
  const full = typeof player?.full_name === 'string' ? player.full_name.trim() : '';
  if (full) return full;
  const parts = [player?.first_name, player?.last_name].filter((value) => typeof value === 'string' && value.trim());
  return parts.join(' ').trim() || `Player ${playerId}`;
}

function normalizedPosition(player) {
  const position = typeof player?.position === 'string' ? player.position.toUpperCase() : null;
  if (position) return position;
  const first = Array.isArray(player?.fantasy_positions) ? player.fantasy_positions.find((item) => typeof item === 'string') : null;
  return first ? String(first).toUpperCase() : null;
}

function rosterCounts(picks, rosterId, playerMap) {
  const counts = Object.fromEntries(CORE_POSITIONS.map((position) => [position, 0]));
  for (const pick of picks) {
    if (String(pick.roster_id ?? '') !== String(rosterId ?? '')) continue;
    const position = String(pick.metadata?.position ?? normalizedPosition(playerMap[pick.player_id]) ?? '').toUpperCase();
    if (position in counts) counts[position] += 1;
  }
  return counts;
}

function requiredSlots(draft) {
  const settings = draft?.settings ?? {};
  return {
    QB: Math.max(0, finiteNumber(settings.slots_qb, 0) ?? 0),
    RB: Math.max(0, finiteNumber(settings.slots_rb, 0) ?? 0),
    WR: Math.max(0, finiteNumber(settings.slots_wr, 0) ?? 0),
    TE: Math.max(0, finiteNumber(settings.slots_te, 0) ?? 0),
  };
}

function needTierFor(position, counts, slots) {
  if (!position || !(position in slots)) return 'DEPTH';
  return counts[position] < slots[position] ? 'REQUIRED' : 'DEPTH';
}

function buildCandidates({ draft, picks, playerMap, myRosterId }) {
  const drafted = new Set(picks.map((pick) => String(pick.player_id ?? '')).filter(Boolean));
  const counts = rosterCounts(picks, myRosterId, playerMap);
  const slots = requiredSlots(draft);
  const rosterKnown = myRosterId != null;
  const candidates = [];
  for (const [playerId, player] of Object.entries(playerMap ?? {})) {
    if (drafted.has(playerId)) continue;
    const position = normalizedPosition(player);
    if (!position || !CORE_POSITIONS.includes(position)) continue;
    const status = typeof player?.status === 'string' ? player.status.toLowerCase() : 'active';
    if (status && !['active', 'inactive', ''].includes(status) && status !== 'unknown') continue;
    const rank = finiteNumber(player?.search_rank, Number.POSITIVE_INFINITY);
    candidates.push({
      playerId,
      name: playerName(player, playerId),
      position,
      team: typeof player?.team === 'string' ? player.team : null,
      injuryStatus: typeof player?.injury_status === 'string' && player.injury_status.trim() ? player.injury_status : null,
      searchRank: Number.isFinite(rank) ? rank : null,
      needTier: rosterKnown ? needTierFor(position, counts, slots) : 'DEPTH',
      sourceSignal: Number.isFinite(rank) ? 'Sleeper search_rank' : 'Sleeper player metadata',
    });
  }
  return candidates
    .sort((a, b) => {
      const need = (a.needTier === 'REQUIRED' ? 0 : 1) - (b.needTier === 'REQUIRED' ? 0 : 1);
      if (need !== 0) return need;
      const rankA = a.searchRank ?? Number.POSITIVE_INFINITY;
      const rankB = b.searchRank ?? Number.POSITIVE_INFINITY;
      if (rankA !== rankB) return rankA - rankB;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 80);
}

function phaseFor({ status, userOnClock, userPicksAway, draftCompleted = false }) {
  if (status === 'complete' || draftCompleted) return 'DRAFT_COMPLETE';
  if (status === 'drafting') {
    if (userOnClock) return 'USER_ON_CLOCK';
    if (userPicksAway != null && userPicksAway <= 3) return 'USER_APPROACHING_CLOCK';
    return 'LIVE';
  }
  if (status === 'pre_draft') return 'ARMED';
  return 'SCHEDULED';
}

function pickSummary(pick, playerMap) {
  const player = playerMap?.[pick.player_id] ?? {};
  return {
    pickNo: finiteNumber(pick.pick_no, null),
    round: finiteNumber(pick.round, null),
    draftSlot: finiteNumber(pick.draft_slot, null),
    rosterId: pick.roster_id == null ? null : Number(pick.roster_id),
    playerId: String(pick.player_id ?? ''),
    playerName: playerName(player, String(pick.player_id ?? '')),
    position: String(pick.metadata?.position ?? normalizedPosition(player) ?? '').toUpperCase() || null,
    team: typeof pick.metadata?.team === 'string' ? pick.metadata.team : (typeof player?.team === 'string' ? player.team : null),
    pickedBy: pick.picked_by == null ? null : String(pick.picked_by),
  };
}

function materiality(previousState, nextState) {
  if (!previousState) return ['RUNTIME_INITIALIZED'];
  const triggers = [];
  if (nextState.picks.length > previousState.picks.length) triggers.push('NEW_PICK');
  const previousTop = new Set(previousState.candidates.slice(0, 8).map((candidate) => candidate.playerId));
  const newPickIds = nextState.picks.slice(previousState.picks.length).map((pick) => pick.playerId);
  if (newPickIds.some((id) => previousTop.has(id))) triggers.push('TOP_CANDIDATE_REMOVED');
  if (!previousState.userOnClock && nextState.userOnClock) triggers.push('USER_ON_CLOCK');
  if ((previousState.userPicksAway == null || previousState.userPicksAway > 3) && nextState.userPicksAway != null && nextState.userPicksAway <= 3) triggers.push('USER_WITHIN_3_PICKS');
  const previousPositions = previousState.picks.slice(-4).map((pick) => pick.position).filter(Boolean);
  const nextPositions = nextState.picks.slice(-4).map((pick) => pick.position).filter(Boolean);
  if (nextPositions.length >= 3 && new Set(nextPositions).size === 1 && previousPositions.join('|') !== nextPositions.join('|')) triggers.push('POSITION_RUN');
  return [...new Set(triggers)];
}

export function createDraftState({
  draft, picks, tradedPicks = [], playerMap = {}, sleeperUserId = null,
  userRosterId = null, userRosterStatus = null, expectedDraftId = null,
  expectedLeagueId = null, previousState = null,
}) {
  const observedDraftId = String(draft?.draft_id ?? '');
  const authorizedDraftId = expectedDraftId == null ? null : String(expectedDraftId);
  if (authorizedDraftId && observedDraftId !== authorizedDraftId) {
    throw new DraftPickIntegrityError('Observed draft identity differs from the authorized draft', {
      kind: 'DRAFT_MISMATCH', subject: 'draft', expectedDraftId: authorizedDraftId,
      actualDraftId: observedDraftId || null,
    });
  }
  const observedLeagueId = String(draft?.league_id ?? '');
  const authorizedLeagueId = expectedLeagueId == null ? null : String(expectedLeagueId);
  if (authorizedLeagueId && observedLeagueId !== authorizedLeagueId) {
    throw new DraftPickIntegrityError('Observed draft league differs from the authorized workspace', {
      kind: 'LEAGUE_MISMATCH', subject: 'draft', expectedLeagueId: authorizedLeagueId,
      actualLeagueId: observedLeagueId || null,
    });
  }
  const draftType = String(draft?.type ?? '').toLowerCase();
  if (!SUPPORTED_DRAFT_TYPES.has(draftType)) {
    throw new DraftPickIntegrityError(`Draft type ${draftType || 'unknown'} is not supported by pick-clock reconstruction`, {
      kind: 'UNSUPPORTED_DRAFT_TYPE', draftType: draftType || null,
    });
  }
  const { teams, rounds } = requireDraftGeometry(draft);
  const totalPicks = teams * rounds;
  const sortedRawPicks = validateDraftPickSequence(
    picks,
    totalPicks,
    authorizedDraftId ?? observedDraftId ?? null,
    { teams, draftType },
  );
  if (draft?.status === 'complete' && sortedRawPicks.length !== totalPicks) {
    throw new DraftPickIntegrityError('Completed draft has an incomplete authoritative pick history', {
      kind: 'INCOMPLETE_COMPLETE_DRAFT', observedPicks: sortedRawPicks.length, totalPicks,
    });
  }
  const currentPickNo = Math.min(totalPicks + 1, sortedRawPicks.length + 1);
  const draftCompleted = sortedRawPicks.length === totalPicks || draft?.status === 'complete';
  const onClockDraftSlot = !draftCompleted && currentPickNo <= totalPicks
    ? draftSlotForPick(currentPickNo, teams, draftType)
    : null;
  const slotEvidence = classifyDraftSlotEvidence({
    draft, sleeperUserId, userRosterId, userRosterStatus,
  });
  const userSlot = slotEvidence.slot;
  const myRosterId = positiveInteger(userRosterId);
  const userOnClock = draft?.status === 'drafting' && userSlot != null && onClockDraftSlot === userSlot;
  const userPicksAway = !draftCompleted && currentPickNo <= totalPicks
    ? nextUserPickDistance({ currentPickNo, totalPicks, teams, draftType, userSlot })
    : null;
  const summarizedPicks = sortedRawPicks.map((pick) => pickSummary(pick, playerMap));
  const candidates = buildCandidates({ draft, picks: sortedRawPicks, playerMap, myRosterId });

  const semanticBase = {
    draftId: String(draft?.draft_id ?? ''),
    leagueId: draft?.league_id == null ? null : String(draft.league_id),
    season: draft?.season == null ? null : String(draft.season),
    type: draftType,
    status: draft?.status ?? 'unknown',
    startTime: finiteNumber(draft?.start_time, null),
    teams,
    rounds,
    pickTimerSeconds: finiteNumber(draft?.settings?.pick_timer, null),
    currentPickNo,
    currentRound: currentPickNo <= totalPicks ? draftRoundForPick(currentPickNo, teams) : rounds,
    draftCompleted,
    onClockDraftSlot,
    userDraftSlot: userSlot,
    slotEvidenceState: slotEvidence.state,
    myRosterId,
    userOnClock,
    userPicksAway,
    picks: summarizedPicks,
    tradedPicks,
    candidates,
    phase: phaseFor({ status: draft?.status, userOnClock, userPicksAway, draftCompleted }),
    sequence: summarizedPicks.length,
  };
  const semanticHash = sha256(semanticBase);
  const pickDelta = previousState ? Math.max(0, summarizedPicks.length - previousState.picks.length) : summarizedPicks.length;
  const semanticChanged = !previousState || previousState.semanticHash !== semanticHash;
  const stateVersion = previousState
    ? previousState.stateVersion + (semanticChanged ? Math.max(1, pickDelta) : 0)
    : summarizedPicks.length;
  const stateHash = sha256({ ...semanticBase, stateVersion });
  const observedAt = new Date().toISOString();
  const nextState = { ...semanticBase, stateVersion, semanticHash, stateHash, observedAt };
  return { ...nextState, materiality: materiality(previousState, nextState) };
}

export function reconcileDraftPicks(previousPicks, nextPicks, { draftId, baseStateVersion, preStateHash }) {
  const previousOrdered = validateDraftPickSequence(previousPicks, null, draftId);
  const nextOrdered = validateDraftPickSequence(nextPicks, null, draftId);
  const previousByNo = new Map(previousOrdered.map((pick) => [finiteNumber(pick.pick_no, 0), pick]));
  const nextByNo = new Map(nextOrdered.map((pick) => [finiteNumber(pick.pick_no, 0), pick]));
  for (const [pickNo, previous] of previousByNo) {
    const next = nextByNo.get(pickNo);
    if (!next) throw new Error(`Draft pick sequence regressed at pick ${pickNo}`);
    if (draftPickContentHash(previous) !== draftPickContentHash(next)) throw new Error(`Draft pick ${pickNo} reused with conflicting content`);
  }
  const events = [];
  const added = nextOrdered
    .filter((pick) => !previousByNo.has(finiteNumber(pick.pick_no, 0)))
    .sort((a, b) => finiteNumber(a.pick_no, 0) - finiteNumber(b.pick_no, 0));
  let expected = previousOrdered.length + 1;
  let version = baseStateVersion;
  let previousHash = preStateHash;
  for (const pick of added) {
    const pickNo = finiteNumber(pick.pick_no, 0);
    if (pickNo !== expected) throw new Error(`Draft pick sequence is non-contiguous: expected ${expected}, received ${pickNo}`);
    version += 1;
    const eventBase = {
      eventId: pickIdentity(pick),
      draftId,
      eventType: 'PICK_OBSERVED',
      sequence: pickNo,
      baseStateVersion: version - 1,
      stateVersion: version,
      preStateHash: previousHash,
      pick,
    };
    const postStateHash = sha256(eventBase);
    events.push({ ...eventBase, postStateHash, observedAt: new Date().toISOString() });
    previousHash = postStateHash;
    expected += 1;
  }
  return { events };
}

export function resumeDraftStream({ events, cursor, currentState }) {
  if (!cursor) return { mode: 'snapshot' };
  const cursorEvent = events.find((event) => event.sequence === cursor.sequence);
  const expectedEventHash = cursor.eventHash ?? cursor.stateHash;
  if (!cursorEvent || cursorEvent.stateVersion !== cursor.stateVersion || cursorEvent.postStateHash !== expectedEventHash) return { mode: 'snapshot' };
  const missing = events.filter((event) => event.sequence > cursor.sequence).sort((a, b) => a.sequence - b.sequence);
  if (missing.length && missing[0].sequence !== cursor.sequence + 1) return { mode: 'snapshot' };
  if (!missing.length && cursor.stateHash && (currentState.stateVersion !== cursor.stateVersion || currentState.stateHash !== cursor.stateHash)) return { mode: 'snapshot' };
  return { mode: 'events', events: missing };
}

export function pollIntervalForDraft({ status, userOnClock, userPicksAway }) {
  if (status === 'drafting') {
    if (userOnClock) return 750;
    if (userPicksAway != null && userPicksAway <= 3) return 900;
    return 1200;
  }
  if (status === 'pre_draft') return 5000;
  return 60000;
}

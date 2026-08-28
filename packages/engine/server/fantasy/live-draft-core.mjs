// Recovered verbatim from the capsule except this import and the sha256() body
// below: node:crypto's createHash is Node-only and synchronous, while Web
// Crypto is async-only. @b1mu/hash provides a synchronous SHA-256 proven
// byte-equivalent to createHash, so this engine runs unchanged in the browser.
import { sha256Hex } from '@b1mu/hash';

const CORE_POSITIONS = ['QB', 'RB', 'WR', 'TE'];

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

function pickIdentity(pick) {
  return `${pick.draft_id ?? ''}:${finiteNumber(pick.pick_no, 0)}:${pick.player_id ?? ''}`;
}

function pickContentHash(pick) {
  return sha256({
    draft_id: pick.draft_id ?? null,
    pick_no: finiteNumber(pick.pick_no, null),
    round: finiteNumber(pick.round, null),
    draft_slot: finiteNumber(pick.draft_slot, null),
    roster_id: pick.roster_id == null ? null : String(pick.roster_id),
    player_id: pick.player_id == null ? null : String(pick.player_id),
    picked_by: pick.picked_by == null ? null : String(pick.picked_by),
    is_keeper: pick.is_keeper ?? null,
  });
}

function teamsForDraft(draft) {
  return Math.max(1, finiteNumber(draft?.settings?.teams, 0) || Object.keys(draft?.slot_to_roster_id ?? {}).length || 1);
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

function userDraftSlot(draft, sleeperUserId) {
  if (!sleeperUserId) return null;
  const direct = finiteNumber(draft?.draft_order?.[sleeperUserId], null);
  return direct && direct > 0 ? direct : null;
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
      needTier: needTierFor(position, counts, slots),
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

function phaseFor({ status, userOnClock, userPicksAway }) {
  if (status === 'complete') return 'DRAFT_COMPLETE';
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

export function createDraftState({ draft, picks, tradedPicks = [], playerMap = {}, sleeperUserId = null, previousState = null }) {
  const teams = teamsForDraft(draft);
  const rounds = Math.max(1, finiteNumber(draft?.settings?.rounds, 1) ?? 1);
  const totalPicks = teams * rounds;
  const sortedRawPicks = [...picks].sort((a, b) => finiteNumber(a.pick_no, 0) - finiteNumber(b.pick_no, 0));
  const currentPickNo = Math.min(totalPicks + 1, sortedRawPicks.length + 1);
  const onClockDraftSlot = currentPickNo <= totalPicks ? draftSlotForPick(currentPickNo, teams, draft?.type) : null;
  const userSlot = userDraftSlot(draft, sleeperUserId);
  const myRosterId = userSlot ? finiteNumber(draft?.slot_to_roster_id?.[String(userSlot)], null) : null;
  const userOnClock = draft?.status === 'drafting' && userSlot != null && onClockDraftSlot === userSlot;
  const userPicksAway = currentPickNo <= totalPicks ? nextUserPickDistance({ currentPickNo, totalPicks, teams, draftType: draft?.type, userSlot }) : null;
  const summarizedPicks = sortedRawPicks.map((pick) => pickSummary(pick, playerMap));
  const candidates = buildCandidates({ draft, picks: sortedRawPicks, playerMap, myRosterId });

  const semanticBase = {
    draftId: String(draft?.draft_id ?? ''),
    leagueId: draft?.league_id == null ? null : String(draft.league_id),
    season: draft?.season == null ? null : String(draft.season),
    type: draft?.type ?? 'unknown',
    status: draft?.status ?? 'unknown',
    startTime: finiteNumber(draft?.start_time, null),
    teams,
    rounds,
    pickTimerSeconds: finiteNumber(draft?.settings?.pick_timer, null),
    currentPickNo,
    currentRound: currentPickNo <= totalPicks ? draftRoundForPick(currentPickNo, teams) : rounds,
    onClockDraftSlot,
    userDraftSlot: userSlot,
    myRosterId,
    userOnClock,
    userPicksAway,
    picks: summarizedPicks,
    tradedPicks,
    candidates,
    phase: phaseFor({ status: draft?.status, userOnClock, userPicksAway }),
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
  const previousByNo = new Map(previousPicks.map((pick) => [finiteNumber(pick.pick_no, 0), pick]));
  const nextByNo = new Map(nextPicks.map((pick) => [finiteNumber(pick.pick_no, 0), pick]));
  for (const [pickNo, previous] of previousByNo) {
    const next = nextByNo.get(pickNo);
    if (!next) throw new Error(`Draft pick sequence regressed at pick ${pickNo}`);
    if (pickContentHash(previous) !== pickContentHash(next)) throw new Error(`Draft pick ${pickNo} reused with conflicting content`);
  }
  const events = [];
  const added = [...nextPicks]
    .filter((pick) => !previousByNo.has(finiteNumber(pick.pick_no, 0)))
    .sort((a, b) => finiteNumber(a.pick_no, 0) - finiteNumber(b.pick_no, 0));
  let expected = previousPicks.length + 1;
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraftState,
  reconcileDraftPicks,
  resumeDraftStream,
  pollIntervalForDraft,
} from '../server/fantasy/live-draft-core.mjs';

const draft = {
  draft_id: 'draft-1',
  league_id: 'league-1',
  type: 'snake',
  status: 'drafting',
  season: '2026',
  start_time: 1,
  settings: { teams: 4, rounds: 4, pick_timer: 60, slots_qb: 1, slots_rb: 2, slots_wr: 2, slots_te: 1, slots_flex: 1, slots_bn: 3 },
  draft_order: { userA: 2, userB: 1, userC: 3, userD: 4 },
  slot_to_roster_id: { '1': 11, '2': 22, '3': 33, '4': 44 },
};

const playerMap = {
  p1: { player_id: 'p1', first_name: 'Alpha', last_name: 'Runner', position: 'RB', fantasy_positions: ['RB'], team: 'BUF', status: 'Active', search_rank: 12 },
  p2: { player_id: 'p2', first_name: 'Beta', last_name: 'Wide', position: 'WR', fantasy_positions: ['WR'], team: 'PHI', status: 'Active', search_rank: 9 },
  p3: { player_id: 'p3', first_name: 'Gamma', last_name: 'QB', position: 'QB', fantasy_positions: ['QB'], team: 'KC', status: 'Active', search_rank: 4 },
  p4: { player_id: 'p4', first_name: 'Delta', last_name: 'Tight', position: 'TE', fantasy_positions: ['TE'], team: 'SF', status: 'Active', search_rank: 18 },
};

function pick(pickNo, playerId, draftSlot, rosterId, position) {
  const round = Math.floor((pickNo - 1) / 4) + 1;
  return {
    player_id: playerId,
    picked_by: `user-${rosterId}`,
    roster_id: String(rosterId),
    round,
    draft_slot: draftSlot,
    pick_no: pickNo,
    metadata: { position, player_id: playerId },
    draft_id: 'draft-1',
  };
}

test('createDraftState derives the next on-clock slot and user distance in a snake draft', () => {
  const state = createDraftState({
    draft,
    picks: [pick(1, 'p3', 1, 11, 'QB')],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 22,
    previousState: null,
  });
  assert.equal(state.currentPickNo, 2);
  assert.equal(state.onClockDraftSlot, 2);
  assert.equal(state.userOnClock, true);
  assert.equal(state.userPicksAway, 0);
  assert.equal(state.phase, 'USER_ON_CLOCK');
});

test('cold-start state rejects a missing pick number instead of advancing by array length', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [pick(1, 'p1', 1, 11, 'RB'), pick(3, 'p2', 3, 33, 'WR')],
      tradedPicks: [],
      playerMap,
      sleeperUserId: 'userA',
      previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'GAP'
      && error?.details?.expected === 2,
  );
});

test('cold-start state rejects a duplicate pick number instead of double-counting progress', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [pick(1, 'p1', 1, 11, 'RB'), pick(1, 'p2', 1, 11, 'WR')],
      tradedPicks: [],
      playerMap,
      sleeperUserId: 'userA',
      previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'DUPLICATE'
      && error?.details?.pickNo === 1,
  );
});

test('cold-start state rejects pick numbers outside the declared draft range', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [pick(17, 'p1', 1, 11, 'RB')],
      tradedPicks: [],
      playerMap,
      sleeperUserId: 'userA',
      previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'OUT_OF_RANGE'
      && error?.details?.pickNo === 17,
  );
});

test('cold-start state rejects a pick whose round contradicts pick_no', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [{ ...pick(1, 'p1', 1, 11, 'RB'), round: 9 }],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'ROUND_MISMATCH'
      && error?.details?.expected === 1
      && error?.details?.actual === 9,
  );
});

test('cold-start state rejects a pick whose draft slot contradicts pick_no', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [{ ...pick(1, 'p1', 1, 11, 'RB'), draft_slot: 2 }],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'SLOT_MISMATCH'
      && error?.details?.expected === 1
      && error?.details?.actual === 2,
  );
});

test('unsupported auction drafts cannot produce linear clock claims', () => {
  assert.throws(
    () => createDraftState({
      draft: { ...draft, type: 'auction' },
      picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'UNSUPPORTED_DRAFT_TYPE'
      && error?.details?.draftType === 'auction',
  );
});

test('malformed declared draft geometry is rejected instead of bypassing round and slot checks', () => {
  for (const [field, value] of [['teams', 4.5], ['rounds', 4.5], ['teams', null], ['rounds', null]]) {
    const malformed = {
      ...draft,
      settings: { ...draft.settings, [field]: value },
    };
    assert.throws(
      () => createDraftState({
        draft: malformed,
        picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
      }),
      (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
        && error?.details?.kind === 'INVALID_DRAFT_GEOMETRY'
        && error?.details?.field === field,
      `${field}=${value} must fail closed`,
    );
  }
});

test('cold-start state rejects a pick without a usable player identity', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [{ ...pick(1, 'p1', 1, 11, 'RB'), player_id: null }],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'INVALID_PLAYER',
  );
});

test('cold-start state rejects a pick attributed to another draft', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [{ ...pick(1, 'p1', 1, 11, 'RB'), draft_id: 'foreign-draft' }],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'DRAFT_MISMATCH',
  );
});

test('cold-start state rejects drafting the same player more than once', () => {
  assert.throws(
    () => createDraftState({
      draft,
      picks: [pick(1, 'p1', 1, 11, 'RB'), pick(2, 'p1', 2, 22, 'RB')],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'DUPLICATE_PLAYER'
      && error?.details?.playerId === 'p1',
  );
});

test('a full contiguous draft stops at the declared final round', () => {
  const snakeSlots = [1, 2, 3, 4, 4, 3, 2, 1, 1, 2, 3, 4, 4, 3, 2, 1];
  const fullPicks = Array.from({ length: 16 }, (_, index) => {
    const no = index + 1;
    const slot = snakeSlots[index];
    return pick(no, `selected-${no}`, slot, slot * 11, 'RB');
  });
  const state = createDraftState({
    draft,
    picks: fullPicks,
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    previousState: null,
  });

  assert.equal(state.currentPickNo, 17);
  assert.equal(state.currentRound, 4);
  assert.equal(state.draftCompleted, true);
  assert.equal(state.phase, 'DRAFT_COMPLETE');
});

test('completed status with an incomplete pick history is not accepted as verified completion', () => {
  assert.throws(
    () => createDraftState({
      draft: { ...draft, status: 'complete' },
      picks: [pick(1, 'p1', 1, 11, 'RB')],
      tradedPicks: [], playerMap, sleeperUserId: 'userA', userRosterId: 22, previousState: null,
    }),
    (error) => error?.code === 'DRAFT_PICK_INTEGRITY'
      && error?.details?.kind === 'INCOMPLETE_COMPLETE_DRAFT'
      && error?.details?.observedPicks === 1
      && error?.details?.totalPicks === 16,
  );
});

test('a slot mapping tied to the observed user roster is provisional without draft_order', () => {
  const state = createDraftState({
    draft: { ...draft, draft_order: null },
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 22,
    previousState: null,
  });

  assert.equal(state.userDraftSlot, 2);
  assert.equal(state.myRosterId, 22);
  assert.equal(state.slotEvidenceState, 'PROVISIONAL');
  assert.equal(state.userOnClock, false);
  assert.equal(state.userPicksAway, 1);
});

test('a slot mapping without a resolved user roster stays mapping-observed and makes no clock claim', () => {
  const state = createDraftState({
    draft: { ...draft, draft_order: null },
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: null,
    previousState: null,
  });

  assert.equal(state.userDraftSlot, null);
  assert.equal(state.slotEvidenceState, 'MAPPING_OBSERVED');
  assert.equal(state.userOnClock, false);
  assert.equal(state.userPicksAway, null);
});

test('missing roster evidence stays null and cannot fabricate roster needs', () => {
  const state = createDraftState({
    draft: { ...draft, draft_order: null },
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: null,
    previousState: null,
  });

  assert.equal(state.myRosterId, null);
  assert.ok(state.candidates.length > 0);
  assert.ok(state.candidates.every((candidate) => candidate.needTier === 'DEPTH'));
});

test('an invalid roster identifier cannot become a roster authority', () => {
  const state = createDraftState({
    draft: { ...draft, draft_order: null },
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 0,
    previousState: null,
  });

  assert.equal(state.myRosterId, null);
  assert.equal(state.userDraftSlot, null);
  assert.notEqual(state.slotEvidenceState, 'PROVISIONAL');
});

test('draft_order and roster mapping agreement corroborate the same slot', () => {
  const state = createDraftState({
    draft,
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 22,
    previousState: null,
  });

  assert.equal(state.userDraftSlot, 2);
  assert.equal(state.slotEvidenceState, 'CORROBORATED');
});

test('incompatible concrete slot claims are conflicted and suppress on-clock math', () => {
  const state = createDraftState({
    draft: { ...draft, draft_order: { userA: 1 } },
    picks: [],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 22,
    previousState: null,
  });

  assert.equal(state.slotEvidenceState, 'CONFLICTED');
  assert.equal(state.userDraftSlot, null);
  assert.equal(state.userOnClock, false);
  assert.equal(state.userPicksAway, null);
});

test('slot evidence changes semantic identity even when the numeric slot stays the same', () => {
  const mappingOnly = createDraftState({
    draft: { ...draft, draft_order: null },
    picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', userRosterId: 22, previousState: null,
  });
  const corroborated = createDraftState({
    draft,
    picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', userRosterId: 22, previousState: null,
  });

  assert.equal(mappingOnly.userDraftSlot, 2);
  assert.equal(corroborated.userDraftSlot, 2);
  assert.notEqual(mappingOnly.slotEvidenceState, corroborated.slotEvidenceState);
  assert.notEqual(mappingOnly.semanticHash, corroborated.semanticHash);
});

test('candidate board removes drafted players and prioritizes an unfilled required position before Sleeper search rank', () => {
  const state = createDraftState({
    draft,
    picks: [pick(1, 'p3', 1, 11, 'QB')],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
    userRosterId: 22,
    previousState: null,
  });
  assert.equal(state.candidates.some((candidate) => candidate.playerId === 'p3'), false);
  assert.equal(state.candidates[0].needTier, 'REQUIRED');
  assert.equal(state.candidates[0].sourceSignal, 'Sleeper search_rank');
});

test('reconcileDraftPicks emits contiguous new events, is idempotent, and rejects conflicting reuse of a pick number', () => {
  const first = [pick(1, 'p1', 1, 11, 'RB')];
  const second = [...first, pick(2, 'p2', 2, 22, 'WR')];
  const delta = reconcileDraftPicks(first, second, { draftId: 'draft-1', baseStateVersion: 7, preStateHash: 'abc' });
  assert.equal(delta.events.length, 1);
  assert.equal(delta.events[0].sequence, 2);
  assert.equal(delta.events[0].baseStateVersion, 7);
  assert.equal(reconcileDraftPicks(second, second, { draftId: 'draft-1', baseStateVersion: 8, preStateHash: 'def' }).events.length, 0);
  const conflict = [pick(1, 'p4', 1, 11, 'TE')];
  assert.throws(() => reconcileDraftPicks(first, conflict, { draftId: 'draft-1', baseStateVersion: 7, preStateHash: 'abc' }), /conflicting content/i);
});

test('reconciliation treats consequential pick metadata changes as a provider correction', () => {
  const original = pick(1, 'p1', 1, 11, 'RB');
  const changed = { ...original, metadata: { ...original.metadata, position: 'WR', team: 'NYJ' } };

  assert.throws(
    () => reconcileDraftPicks([original], [changed], {
      draftId: 'draft-1', baseStateVersion: 1, preStateHash: 'before',
    }),
    /conflicting content/i,
  );
});

test('resumeDraftStream returns deltas for a contiguous cursor and a snapshot when cursor integrity cannot be proven', () => {
  const events = [
    { eventId: 'draft-1:1:p1', sequence: 1, stateVersion: 1, postStateHash: 'h1' },
    { eventId: 'draft-1:2:p2', sequence: 2, stateVersion: 2, postStateHash: 'h2' },
  ];
  assert.deepEqual(resumeDraftStream({ events, cursor: { sequence: 1, stateVersion: 1, stateHash: 'h1' }, currentState: { stateVersion: 2, stateHash: 'h2' } }), { mode: 'events', events: [events[1]] });
  assert.deepEqual(resumeDraftStream({ events, cursor: { sequence: 1, stateVersion: 1, stateHash: 'wrong' }, currentState: { stateVersion: 2, stateHash: 'h2' } }), { mode: 'snapshot' });
});

test('poll cadence is aggressive only while the draft is active and user timing is material', () => {
  assert.equal(pollIntervalForDraft({ status: 'drafting', userOnClock: true, userPicksAway: 0 }), 750);
  assert.equal(pollIntervalForDraft({ status: 'drafting', userOnClock: false, userPicksAway: 2 }), 900);
  assert.equal(pollIntervalForDraft({ status: 'drafting', userOnClock: false, userPicksAway: 8 }), 1200);
  assert.equal(pollIntervalForDraft({ status: 'pre_draft', userOnClock: false, userPicksAway: null }), 5000);
  assert.equal(pollIntervalForDraft({ status: 'complete', userOnClock: false, userPicksAway: null }), 60000);
});

test('resume cursor can bind event integrity separately from the latest rendered snapshot hash', () => {
  const events = [
    { eventId: 'draft-1:1:p1', sequence: 1, stateVersion: 1, postStateHash: 'event-h1' },
    { eventId: 'draft-1:2:p2', sequence: 2, stateVersion: 2, postStateHash: 'event-h2' },
  ];
  const currentState = { stateVersion: 2, stateHash: 'snapshot-h2' };
  assert.deepEqual(
    resumeDraftStream({ events, cursor: { sequence: 1, stateVersion: 1, eventHash: 'event-h1', stateHash: 'snapshot-h1' }, currentState }),
    { mode: 'events', events: [events[1]] },
  );
  assert.deepEqual(
    resumeDraftStream({ events, cursor: { sequence: 2, stateVersion: 2, eventHash: 'event-h2', stateHash: 'snapshot-h2' }, currentState }),
    { mode: 'events', events: [] },
  );
});

test('identical semantic draft observations keep the same state version and hash even when re-observed later', async () => {
  const first = createDraftState({ draft, picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null });
  await new Promise((resolve) => setTimeout(resolve, 2));
  const second = createDraftState({ draft, picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: first });
  assert.equal(second.stateVersion, first.stateVersion);
  assert.equal(second.stateHash, first.stateHash);
  assert.notEqual(second.observedAt, first.observedAt);
});

test('a non-pick authoritative draft transition advances state version exactly once', () => {
  const pre = createDraftState({ draft: { ...draft, status: 'pre_draft' }, picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: null });
  const live = createDraftState({ draft: { ...draft, status: 'drafting' }, picks: [], tradedPicks: [], playerMap, sleeperUserId: 'userA', previousState: pre });
  assert.equal(live.stateVersion, pre.stateVersion + 1);
  assert.notEqual(live.stateHash, pre.stateHash);
});

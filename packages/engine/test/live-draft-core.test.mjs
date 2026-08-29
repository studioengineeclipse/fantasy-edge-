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
    previousState: null,
  });
  assert.equal(state.currentPickNo, 2);
  assert.equal(state.onClockDraftSlot, 2);
  assert.equal(state.userOnClock, true);
  assert.equal(state.userPicksAway, 0);
  assert.equal(state.phase, 'USER_ON_CLOCK');
});

test('candidate board removes drafted players and prioritizes an unfilled required position before Sleeper search rank', () => {
  const state = createDraftState({
    draft,
    picks: [pick(1, 'p3', 1, 11, 'QB')],
    tradedPicks: [],
    playerMap,
    sleeperUserId: 'userA',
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

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDraftObserver, identityKey, identityMatches, semanticIdentity, shouldRequestOmega,
} from './draft-observer.mjs';

const PLAYERS = {
  100: { player_id: '100', full_name: 'A Back', position: 'RB', team: 'SF', search_rank: 1, status: 'active' },
  101: { player_id: '101', full_name: 'B Wide', position: 'WR', team: 'KC', search_rank: 2, status: 'active' },
  102: { player_id: '102', full_name: 'C Tight', position: 'TE', team: 'NE', search_rank: 3, status: 'active' },
};

const DRAFT = {
  draft_id: 'd1', league_id: 'L1', season: '2026', type: 'snake', status: 'drafting',
  settings: { teams: 2, rounds: 3, slots_rb: 1, slots_wr: 1, teams_count: 2 },
  draft_order: { 'user-me': 1 }, slot_to_roster_id: { 1: 1, 2: 2 },
};

const pick = (no, playerId, rosterId, slot) => ({
  draft_id: 'd1', pick_no: no, round: Math.ceil(no / 2), draft_slot: slot,
  roster_id: rosterId, player_id: playerId, metadata: { position: PLAYERS[playerId].position },
});

function observerOver(pickSets) {
  let index = 0;
  const observer = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => pickSets[Math.min(index, pickSets.length - 1)],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
  });
  observer.setDraftId('d1');
  return { observer, advance: () => { index += 1; } };
}

test('observes an initial draft state and derives its semantic identity', async () => {
  const { observer } = observerOver([[]]);
  const result = await observer.observe({ reconcile: false });
  assert.equal(result.state.draftId, 'd1');
  assert.equal(result.identity.draftId, 'd1');
  assert.equal(typeof result.identity.semanticHash, 'string');
  assert.equal(result.identity.semanticHash.length, 64);
});

test('a new pick changes identity and reports a reconciliation event', async () => {
  const { observer, advance } = observerOver([[], [pick(1, '100', 1, 1)]]);
  const first = await observer.observe({ reconcile: false });
  advance();
  const second = await observer.observe();

  assert.equal(second.changed, true);
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0].eventType, 'PICK_OBSERVED');
  assert.notEqual(first.identity.semanticHash, second.identity.semanticHash);
  assert.equal(second.state.picks.length, 1);
});

test('an unchanged draft reports no identity change', async () => {
  const { observer } = observerOver([[pick(1, '100', 1, 1)]]);
  await observer.observe({ reconcile: false });
  const again = await observer.observe();
  assert.equal(again.changed, false);
  assert.equal(again.events.length, 0);
});

test('a regressed or conflicting pick sequence fails closed instead of being smoothed', async () => {
  // Sleeper shows pick 1 attributed to a different player on the second read.
  const { observer, advance } = observerOver([
    [pick(1, '100', 1, 1)],
    [pick(1, '101', 1, 1)],
  ]);
  await observer.observe({ reconcile: false });
  advance();
  await assert.rejects(() => observer.observe(), /reused with conflicting content/);

  // A vanished pick is also rejected rather than silently accepted.
  const regressed = observerOver([
    [pick(1, '100', 1, 1), pick(2, '101', 2, 2)],
    [pick(1, '100', 1, 1)],
  ]);
  await regressed.observer.observe({ reconcile: false });
  regressed.advance();
  await assert.rejects(() => regressed.observer.observe(), /regressed/);
});

test('resume drops local continuity and rebuilds from the provider', async () => {
  // Simulates a backgrounded PWA: the tab slept through picks 1 and 2.
  const { observer, advance } = observerOver([
    [],
    [pick(1, '100', 1, 1), pick(2, '101', 2, 2)],
  ]);
  await observer.observe({ reconcile: false });
  advance();

  // A plain observe would reconcile a two-pick jump; resume rebuilds instead,
  // which is what makes waking from suspend safe.
  const resumed = await observer.resume('d1');
  assert.equal(resumed.state.picks.length, 2);
  assert.equal(resumed.events.length, 0);
  assert.equal(resumed.state.stateVersion, 2, 'a fresh rebuild counts picks, not observations');
});

test('poll cadence follows the recovered rule for each phase', async () => {
  const { observer } = observerOver([[]]);
  await observer.observe({ reconcile: false });
  // 2 teams, user in slot 1, no picks yet -> user is on the clock.
  assert.equal(observer.state.userOnClock, true);
  assert.equal(observer.interval(), 750);

  const pre = createDraftObserver({
    fetchDraft: async () => ({ ...DRAFT, status: 'pre_draft' }),
    fetchPicks: async () => [],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
  });
  pre.setDraftId('d1');
  await pre.observe({ reconcile: false });
  assert.equal(pre.interval(), 5000);
});

test('autonomous omega analysis is requested on material transitions, not every poll', async () => {
  // A brand-new runtime only reports RUNTIME_INITIALIZED, which is not a deep
  // trigger on its own — but being on the clock is.
  assert.equal(shouldRequestOmega({ materiality: ['RUNTIME_INITIALIZED'], userOnClock: false, userPicksAway: 9 }), false);
  assert.equal(shouldRequestOmega({ materiality: ['NEW_PICK'], userOnClock: false, userPicksAway: 9 }), true);
  assert.equal(shouldRequestOmega({ materiality: [], userOnClock: true }), true);
  assert.equal(shouldRequestOmega({ materiality: [], userOnClock: false, userPicksAway: 3 }), true);
  assert.equal(shouldRequestOmega({ materiality: [], userOnClock: false, userPicksAway: 4 }), false);
  assert.equal(shouldRequestOmega(null), false);
});

test('a transport failure preserves the last good state rather than blanking the board', async () => {
  const { observer } = observerOver([[pick(1, '100', 1, 1)]]);
  await observer.observe({ reconcile: false });
  const before = observer.identity;

  const degraded = observer.fail(new Error('sleeper 503'));
  assert.equal(degraded.degraded, true);
  assert.deepEqual(degraded.identity, before, 'last known board survives the failure');
  assert.equal(observer.lastError, 'sleeper 503');
});

test('identity helpers distinguish content from execution history', () => {
  const identity = { draftId: 'd1', sequence: 4, semanticHash: 'a'.repeat(64) };
  assert.equal(identityMatches(identity, { ...identity }), true);
  assert.equal(identityMatches(identity, { ...identity, sequence: 5 }), false);
  assert.equal(identityKey(identity), `d1:4:${'a'.repeat(64)}`);
  assert.equal(identityKey(null), null);
  assert.equal(semanticIdentity(null), null);
});

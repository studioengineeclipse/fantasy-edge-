import test from 'node:test';
import assert from 'node:assert/strict';
import { projectLeagueIntelligence } from '../server/fantasy/league-intelligence-core.mjs';

const context = {
  sleeperUserId: 'u1',
  selectedLeague: { sleeperLeagueId: 'l1', name: 'Omega', season: '2026', status: 'in_season', lastSyncedAt: new Date('2026-08-15T20:00:00Z') },
  rosterSnapshots: [
    { rosterId: 1, ownerId: 'u1', playerIds: ['a','b','c'], starterIds: ['a','b'], record: { wins: 2, losses: 1, pointsFor: 300 } },
    { rosterId: 2, ownerId: 'u2', playerIds: ['d','e','f'], starterIds: ['d','e'], record: { wins: 1, losses: 2, pointsFor: 260 } },
    { rosterId: 1, ownerId: 'u1', playerIds: ['OLD'], starterIds: ['OLD'], record: { wins: 1, losses: 1, pointsFor: 200 } },
  ],
  matchups: [
    { rosterId: 1, matchupId: 7, points: 91.5, starters: ['a','b'], playerIds: ['a','b','c'] },
    { rosterId: 2, matchupId: 7, points: 80, starters: ['d','e'], playerIds: ['d','e','f'] },
  ],
  transactions: [
    { transactionId: 'w1', type: 'waiver', status: 'complete', createdAt: 3, waiverBid: 10, adds: ['p1'], drops: ['x'] },
    { transactionId: 'w2', type: 'waiver', status: 'complete', createdAt: 2, waiverBid: 20, adds: ['p2'], drops: ['y'] },
    { transactionId: 'w3', type: 'waiver', status: 'complete', createdAt: 1, waiverBid: 30, adds: ['p3'], drops: ['z'] },
    { transactionId: 't1', type: 'trade', status: 'complete', createdAt: 4, waiverBid: null, adds: ['a'], drops: ['d'] },
  ],
  latestSync: { status: 'completed', completedAt: new Date('2026-08-15T20:00:00Z'), recordsFetched: 10 },
};

test('Sleeper-native intelligence resolves the user roster and computes current observed matchup differential without inventing win probability', () => {
  const result = projectLeagueIntelligence(context);
  assert.equal(result.matchup.label, 'OBSERVED_SCORE_STATE');
  assert.equal(result.matchup.myRosterId, 1);
  assert.equal(result.matchup.opponentRosterId, 2);
  assert.equal(result.matchup.scoreDifferential, 11.5);
  assert.equal(result.matchup.winProbability, null);
  assert.equal(result.edge.label, 'OBSERVED_EDGE_SIGNALS');
  assert.equal(result.edge.signals.some((signal) => signal.type === 'MATCHUP_LEAD' && signal.value === 11.5), true);
});

test('waiver intelligence turns actual completed FAAB history into a deterministic market reference, not a fabricated bid recommendation', () => {
  const result = projectLeagueIntelligence(context);
  assert.deepEqual(result.waivers.market, { sampleSize: 3, medianBid: 20, averageBid: 20, maxBid: 30, minBid: 10 });
  assert.equal(result.waivers.label, 'OBSERVED_FAAB_MARKET');
  assert.equal(result.waivers.recommendation, null);
});

test('players and trades use latest observed rows and surface actual transaction activity instead of placeholder cards', () => {
  const result = projectLeagueIntelligence(context);
  assert.equal(result.players.rosters.length, 2);
  assert.deepEqual(result.players.rosters.find((roster) => roster.rosterId === 1)?.playerIds, ['a','b','c']);
  assert.equal(result.trades.label, 'OBSERVED_TRADE_ACTIVITY');
  assert.equal(result.trades.recentTrades.length, 1);
  assert.equal(result.trades.recommendation, null);
});

test('missing authoritative data stays provider-limited and never generates fake metrics', () => {
  const result = projectLeagueIntelligence({ sleeperUserId: null, rosterSnapshots: [], matchups: [], transactions: [] });
  assert.equal(result.edge.label, 'provider-limited');
  assert.equal(result.matchup.winProbability, null);
  assert.equal(result.waivers.market, null);
  assert.equal(result.trades.recommendation, null);
});

test('multiple owner or co-owner roster claims remain unresolved', () => {
  const result = projectLeagueIntelligence({
    sleeperUserId: 'u1',
    rosterSnapshots: [
      { rosterId: 1, ownerId: 'u1', coOwnerIds: [], playerIds: [], starterIds: [], record: {} },
      { rosterId: 2, ownerId: 'u2', coOwnerIds: ['u1'], playerIds: [], starterIds: [], record: {} },
    ],
    matchups: [],
    transactions: [],
  });

  assert.equal(result.players.myRosterId, null);
  assert.equal(result.matchup.myRosterId, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLeagueIntelligenceContext,
  normalizeMatchups,
  normalizeRosters,
  normalizeTransactions,
} from '../server/fantasy/sleeper-normalize.mjs';
import { projectLeagueIntelligence } from '../server/fantasy/league-intelligence-core.mjs';

// Shapes taken from Sleeper's documented read-only responses.
const RAW_ROSTERS = [
  {
    roster_id: 1, owner_id: 'user-me', players: ['4034', '6794', '5045'],
    starters: ['4034', '6794'], settings: { wins: 3, losses: 1, fpts: 412.5 },
  },
  {
    roster_id: 2, owner_id: 'user-rival', players: ['1234', '5678'],
    starters: ['1234'], settings: { wins: 2, losses: 2, fpts: 388.1 },
  },
];

const RAW_MATCHUPS = [
  { roster_id: 1, matchup_id: 7, points: 101.4, starters: ['4034'], players: ['4034', '6794'] },
  { roster_id: 2, matchup_id: 7, points: 96.2, starters: ['1234'], players: ['1234'] },
];

const RAW_TRANSACTIONS = [
  {
    transaction_id: 't1', type: 'waiver', status: 'complete', created: 1756300000000,
    settings: { waiver_bid: 24 }, adds: { '9999': 1 }, drops: { '5045': 1 },
  },
  {
    transaction_id: 't2', type: 'waiver', status: 'complete', created: 1756300100000,
    settings: { waiver_bid: 12 }, adds: { '8888': 2 }, drops: {},
  },
  {
    transaction_id: 't3', type: 'trade', status: 'complete', created: 1756300200000,
    settings: {}, adds: { '7777': 1 }, drops: { '1234': 2 },
  },
];

test('normalizes rosters into projector row shape', () => {
  const rows = normalizeRosters(RAW_ROSTERS);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    rosterId: 1,
    ownerId: 'user-me',
    coOwnerIds: [],
    playerIds: ['4034', '6794', '5045'],
    starterIds: ['4034', '6794'],
    record: { wins: 3, losses: 1, pointsFor: 412.5 },
  });
});

test('normalization preserves co-owner identity for downstream roster authority', () => {
  const [row] = normalizeRosters([{
    roster_id: 7,
    owner_id: 'primary-owner',
    co_owners: ['co-owner', 42, null],
    players: [],
    starters: [],
    settings: {},
  }]);

  assert.deepEqual(row.coOwnerIds, ['co-owner']);
});

test('normalization preserves Sleeper fractional season points', () => {
  const [row] = normalizeRosters([{
    roster_id: 7,
    settings: { fpts: 1617, fpts_decimal: 78 },
  }]);

  assert.equal(row.record.pointsFor, 1617.78);
});

test('normalizes matchups and transactions', () => {
  assert.deepEqual(normalizeMatchups(RAW_MATCHUPS)[0], {
    rosterId: 1, matchupId: 7, points: 101.4, starters: ['4034'], playerIds: ['4034', '6794'],
  });
  const transactions = normalizeTransactions(RAW_TRANSACTIONS);
  assert.equal(transactions[0].waiverBid, 24);
  assert.deepEqual(transactions[0].adds, ['9999']);
  assert.deepEqual(transactions[0].drops, ['5045']);
});

test('malformed provider payloads drop fields instead of fabricating them', () => {
  assert.deepEqual(normalizeRosters(null), []);
  assert.deepEqual(normalizeRosters('nope'), []);
  assert.deepEqual(normalizeRosters([null, 'x', 42]), []);
  // roster without a usable roster_id is dropped entirely, not defaulted to 0
  assert.deepEqual(normalizeRosters([{ owner_id: 'u', players: ['1'] }]), []);
  // missing settings yields nulls, never invented records
  assert.deepEqual(normalizeRosters([{ roster_id: 5 }])[0].record, {
    wins: null, losses: null, pointsFor: null,
  });
  // non-string player entries are filtered out
  assert.deepEqual(normalizeRosters([{ roster_id: 5, players: ['a', 3, null] }])[0].playerIds, ['a']);
  // transaction without an id is dropped
  assert.deepEqual(normalizeTransactions([{ type: 'waiver' }]), []);
});

test('normalized live payloads drive projectLeagueIntelligence end to end', () => {
  const context = buildLeagueIntelligenceContext({
    sleeperUserId: 'user-me',
    rosters: RAW_ROSTERS,
    matchups: RAW_MATCHUPS,
    transactions: RAW_TRANSACTIONS,
  });
  const projection = projectLeagueIntelligence(context);

  // Matchup identity resolved through owner_id -> roster -> matchup.
  assert.equal(projection.matchup.myRosterId, 1);
  assert.equal(projection.matchup.opponentRosterId, 2);
  assert.equal(projection.matchup.myPoints, 101.4);
  assert.equal(projection.matchup.opponentPoints, 96.2);
  assert.equal(projection.matchup.scoreDifferential, 5.2);

  // The doctrine the whole project is built on: no fabricated forecast.
  assert.equal(projection.matchup.winProbability, null);
  assert.equal(projection.edge.recommendation, null);
  assert.equal(projection.waivers.recommendation, null);
  assert.equal(projection.trades.recommendation, null);

  // FAAB market is computed only from observed completed waiver bids.
  assert.equal(projection.waivers.market.sampleSize, 2);
  assert.equal(projection.waivers.market.medianBid, 18);
  assert.equal(projection.waivers.market.maxBid, 24);
  assert.equal(projection.trades.recentTrades.length, 1);

  assert.equal(projection.players.rosters.length, 2);
  assert.equal(projection.players.rosters[0].starterCount, 2);
});

test('a Sleeper co-owner resolves the same roster and matchup as the primary owner', () => {
  const context = buildLeagueIntelligenceContext({
    sleeperUserId: 'co-owner',
    rosters: [{
      roster_id: 1,
      owner_id: 'primary-owner',
      co_owners: ['co-owner'],
      players: ['4034'],
      starters: ['4034'],
      settings: { wins: 1, losses: 0, fpts: 100, fpts_decimal: 55 },
    }],
    matchups: [{ roster_id: 1, matchup_id: 7, points: 101.4 }],
    transactions: [],
  });
  const projection = projectLeagueIntelligence(context);

  assert.equal(projection.players.myRosterId, 1);
  assert.equal(projection.matchup.myRosterId, 1);
  assert.equal(projection.players.rosters[0].record.pointsFor, 100.55);
});

test('empty league state reports provider-limited rather than inventing signals', () => {
  const projection = projectLeagueIntelligence(
    buildLeagueIntelligenceContext({ sleeperUserId: 'user-me' }),
  );
  assert.equal(projection.matchup.label, 'provider-limited');
  assert.equal(projection.waivers.market, null);
  assert.equal(projection.edge.signals.length, 0);
  assert.equal(projection.matchup.scoreDifferential, null);
});

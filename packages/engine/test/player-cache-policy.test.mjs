import test from 'node:test';
import assert from 'node:assert/strict';
import { selectReferencedPlayers, shouldRefreshPlayerCache } from '../server/fantasy/player-cache-policy.mjs';

test('player cache refreshes when requested identities are missing even if some other cache row is fresh', () => {
  const now = Date.parse('2026-08-15T20:00:00Z');
  assert.equal(shouldRefreshPlayerCache({ requestedCount: 20, cachedCount: 12, latestCacheAt: new Date(now - 1000), now }), true);
});

test('complete player cache stays reusable for 24 hours and refreshes after expiry', () => {
  const now = Date.parse('2026-08-15T20:00:00Z');
  assert.equal(shouldRefreshPlayerCache({ requestedCount: 20, cachedCount: 20, latestCacheAt: new Date(now - 60_000), now }), false);
  assert.equal(shouldRefreshPlayerCache({ requestedCount: 20, cachedCount: 20, latestCacheAt: new Date(now - 25 * 60 * 60 * 1000), now }), true);
});

test('only league-referenced player payloads are selected for persistence', () => {
  const source = { a: { player_id: 'a', full_name: 'A' }, b: { player_id: 'b', full_name: 'B' }, c: { player_id: 'c', full_name: 'C' } };
  assert.deepEqual(selectReferencedPlayers(source, ['c', 'a', 'missing']), [
    { playerId: 'c', payload: source.c },
    { playerId: 'a', payload: source.a },
  ]);
});

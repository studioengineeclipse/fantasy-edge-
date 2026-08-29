import test from 'node:test';
import assert from 'node:assert/strict';

import { createSleeperAdapter } from './sleeper-adapter.mjs';

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// The week defect had to be fixed HERE, not in the router. The adapter used to
// end with `? week : 1`, so an HTTP-200 payload with a missing or malformed
// week silently became week 1 — and mid-season that renders week 1 matchups as
// the current week. Removing the router's `.catch(() => 1)` would not have
// touched it. Every one of these must refuse to synthesize a week.

test('a valid current week is returned', async () => {
  const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse({ week: 7, season: '2026' }) });
  assert.equal(await sleeper.getNflWeek(), 7);
});

test('an HTTP-200 payload with a missing week throws, it does not become week 1', async () => {
  const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse({ season: '2026' }) });
  await assert.rejects(() => sleeper.getNflWeek(), (error) => {
    assert.match(error.message, /week/i);
    return true;
  });
});

test('an HTTP-200 payload with an invalid week throws for every malformed shape', async () => {
  for (const week of [0, -3, 1.5, 'seven', null, {}, [], Number.NaN, Infinity]) {
    const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse({ week }) });
    await assert.rejects(
      () => sleeper.getNflWeek(),
      (error) => error instanceof TypeError || /week/i.test(error.message),
      `week=${JSON.stringify(week)} must not be accepted`,
    );
  }
});

test('a non-object /state/nfl body throws rather than defaulting', async () => {
  for (const body of [null, 'nope', 42, []]) {
    const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse(body) });
    await assert.rejects(() => sleeper.getNflWeek());
  }
});

test('invalid JSON surfaces as a read error, not week 1', async () => {
  const sleeper = createSleeperAdapter({
    fetchFn: async () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  });
  await assert.rejects(() => sleeper.getNflWeek(), /invalid JSON/i);
});

test('an upstream HTTP failure surfaces with its status, not week 1', async () => {
  const sleeper = createSleeperAdapter({ fetchFn: async () => new Response('nope', { status: 503 }) });
  await assert.rejects(() => sleeper.getNflWeek(), (error) => {
    assert.equal(error.status, 503);
    return true;
  });
});

test('a transport failure surfaces, not week 1', async () => {
  const sleeper = createSleeperAdapter({ fetchFn: async () => { throw new TypeError('network down'); } });
  await assert.rejects(() => sleeper.getNflWeek(), (error) => {
    assert.equal(error.status, 0);
    return true;
  });
});

// ------------------------------------------------------------------ identity

test('getUser rejects a payload without a usable user_id', async () => {
  for (const body of [{}, { user_id: '' }, { user_id: 42 }, null]) {
    const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse(body) });
    await assert.rejects(() => sleeper.getUser('terellwtf'), /user_id/);
  }
});

test('getUserLeagues drops malformed league rows rather than inventing fields', async () => {
  const sleeper = createSleeperAdapter({
    fetchFn: async () => jsonResponse([
      { league_id: 'L1', name: 'Real', season: '2026', status: 'pre_draft', total_rosters: 12 },
      { name: 'no id' },
      null,
      'garbage',
    ]),
  });
  const leagues = await sleeper.getUserLeagues('u1', '2026');
  assert.equal(leagues.length, 1);
  assert.equal(leagues[0].league_id, 'L1');
});

test('getLeagueDrafts returns only well-formed drafts for the named league', async () => {
  let path = null;
  const sleeper = createSleeperAdapter({
    fetchFn: async (url) => {
      path = new URL(url).pathname;
      return jsonResponse([
        { draft_id: 'd1', league_id: 'L1', status: 'pre_draft' },
        { league_id: 'L1' },
        null,
        'garbage',
      ]);
    },
  });
  const drafts = await sleeper.getLeagueDrafts('L1');
  assert.equal(path, '/v1/league/L1/drafts');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].draft_id, 'd1');
});

test('getLeagueDrafts rejects a non-array body rather than returning none', async () => {
  const sleeper = createSleeperAdapter({ fetchFn: async () => jsonResponse({ nope: true }) });
  await assert.rejects(() => sleeper.getLeagueDrafts('L1'), /must be an array/);
});

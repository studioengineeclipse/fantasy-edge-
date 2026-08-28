import test from 'node:test';
import assert from 'node:assert/strict';
import { SleeperDraftClient } from '../server/fantasy/sleeper-draft-client.mjs';

test('draft client uses documented GET-only encoded Sleeper endpoints', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/league/league%2F1/drafts')) return Response.json([{ draft_id: 'd1', league_id: 'league/1', status: 'drafting', type: 'snake', season: '2026', settings: { teams: 12, rounds: 15 } }]);
    if (String(url).endsWith('/draft/d1')) return Response.json({ draft_id: 'd1', league_id: 'league/1', status: 'drafting', type: 'snake', season: '2026', settings: { teams: 12, rounds: 15 } });
    if (String(url).endsWith('/draft/d1/picks')) return Response.json([{ draft_id: 'd1', pick_no: 1, round: 1, draft_slot: 1, player_id: 'p1' }]);
    if (String(url).endsWith('/draft/d1/traded_picks')) return Response.json([]);
    throw new Error(`unexpected ${url}`);
  };
  const client = new SleeperDraftClient({ fetchFn, timeoutMs: 1000 });
  assert.equal((await client.getLeagueDrafts('league/1'))[0].draft_id, 'd1');
  assert.equal((await client.getDraft('d1')).draft_id, 'd1');
  assert.equal((await client.getDraftPicks('d1'))[0].pick_no, 1);
  assert.deepEqual(await client.getDraftTradedPicks('d1'), []);
  assert.equal(calls.every((call) => call.init.method === 'GET'), true);
  assert.equal(calls[0].url, 'https://api.sleeper.app/v1/league/league%2F1/drafts');
});

test('draft client rejects malformed pick payloads instead of treating transport success as valid data', async () => {
  const client = new SleeperDraftClient({ fetchFn: async () => Response.json([{ pick_no: 1 }]) });
  await assert.rejects(client.getDraftPicks('d1'), /invalid Sleeper draft pick/i);
});

test('filtered player-universe reads use documented active position filters and preserve source rank metadata', async () => {
  const seen = [];
  const client = new SleeperDraftClient({ fetchFn: async (url) => {
    seen.push(String(url));
    return Response.json({ p1: { player_id: 'p1', full_name: 'Player One', position: 'RB', fantasy_positions: ['RB'], team: 'BUF', status: 'Active', search_rank: 7 } });
  }});
  const players = await client.getActivePlayersByPosition('RB');
  assert.equal(players.p1.search_rank, 7);
  assert.match(seen[0], /players\/nfl\?position=RB&active=true$/);
});

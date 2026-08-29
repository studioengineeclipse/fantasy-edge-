import test from 'node:test';
import assert from 'node:assert/strict';

import { createFantasyService, PreferencesMissingError } from './router.mjs';

const SLEEPER_USER = { user_id: 'u-123', username: 'terellwtf', display_name: 'T', avatar: null };
const league = (id, name) => ({
  league_id: id, name, season: '2026', sport: 'nfl', status: 'pre_draft', total_rosters: 12, avatar: null,
});

// Drafts belonging to the configured league, and one that does not.
const MINE = { draft_id: 'draft-mine', league_id: 'L1', season: '2026', status: 'pre_draft', type: 'snake', start_time: 10, settings: { teams: 12, rounds: 15 } };
const OTHER_LEAGUE = { draft_id: 'draft-other', league_id: 'L2', season: '2026', status: 'drafting', type: 'snake', start_time: 20, settings: { teams: 10, rounds: 15 } };

function harness({ prefs = { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' }, sleeper = {}, draftClient = {} } = {}) {
  let stored = prefs;
  const fetched = [];
  const service = createFantasyService({
    getSession: () => ({ user: { id: 'local-operator' } }),
    getPrefs: () => stored,
    setPrefs: (value) => { stored = value; },
    openaiApiKey: '',
    sleeper: {
      getUser: async () => SLEEPER_USER,
      getUserLeagues: async () => [league('L1', 'Mine')],
      getLeagueDrafts: async (leagueId) => (leagueId === 'L1' ? [MINE] : [OTHER_LEAGUE]),
      getUserDrafts: async () => [MINE, OTHER_LEAGUE],
      getLeagueRosters: async () => [],
      getLeagueMatchups: async () => [],
      getLeagueTransactions: async () => [],
      getNflWeek: async () => 5,
      ...sleeper,
    },
    draftClient: {
      getDraft: async (id) => { fetched.push(id); return id === 'draft-other' ? OTHER_LEAGUE : MINE; },
      getDraftPicks: async () => [],
      getDraftTradedPicks: async () => [],
      getActiveFantasyPlayers: async () => ({}),
      ...draftClient,
    },
  });
  return { service, fetched, prefs: () => stored };
}

// ------------------------------------------------- draft set is league-scoped

test('liveDraft discovers drafts through the configured league, not all user drafts', async () => {
  const seen = [];
  const { service } = harness({
    sleeper: {
      getLeagueDrafts: async (leagueId) => { seen.push(leagueId); return [MINE]; },
      getUserDrafts: async () => { throw new Error('must not enumerate every user draft'); },
    },
  });
  const live = await service.liveDraft();
  assert.deepEqual(seen, ['L1']);
  assert.equal(live.primaryDraftId, 'draft-mine');
});

test('a draft from another league is never selected for this workspace', async () => {
  const { service } = harness({
    sleeper: { getLeagueDrafts: async () => [MINE] },
  });
  const live = await service.liveDraft();
  assert.equal(live.primaryDraftId, 'draft-mine');
  assert.ok(live.allowedDraftIds.includes('draft-mine'));
  assert.ok(!live.allowedDraftIds.includes('draft-other'));
});

// ------------------------------------------- client draftId is not authority

test('refreshDraft rejects a draftId outside the allowed workspace set', async () => {
  const { service, fetched } = harness();
  await assert.rejects(
    () => service.refreshDraft({ draftId: 'draft-other' }),
    /not in this workspace|not authorized|outside/i,
  );
  assert.deepEqual(fetched, [], 'an unauthorized draft must never be fetched');
});

test('askDraftOmega rejects a draftId outside the allowed workspace set', async () => {
  const { service, fetched } = harness();
  await assert.rejects(
    () => service.askDraftOmega({ draftId: 'draft-other', question: 'who now?' }),
    /not in this workspace|not authorized|outside/i,
  );
  assert.deepEqual(fetched, [], 'an unauthorized draft must never be fetched');
});

test('a draftId inside the workspace is accepted', async () => {
  const { service, fetched } = harness();
  const result = await service.refreshDraft({ draftId: 'draft-mine' });
  assert.ok(result.identity);
  assert.deepEqual(fetched, ['draft-mine']);
});

test('a fabricated draftId cannot reach Sleeper even when it exists upstream', async () => {
  const { service, fetched } = harness();
  for (const draftId of ['draft-other', 'someone-elses-draft', '999999']) {
    await assert.rejects(() => service.refreshDraft({ draftId }));
  }
  assert.deepEqual(fetched, []);
});

// ------------------------------------------------- membership revalidation

test('draft authority is refused when the configured league is no longer a member league', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'GONE' },
    sleeper: { getUserLeagues: async () => [league('L1', 'Mine')] },
  });
  await assert.rejects(() => service.liveDraft(), /STALE_SELECTION|no longer/i);
  await assert.rejects(() => service.refreshDraft({ draftId: 'draft-mine' }), /STALE_SELECTION|no longer/i);
});

test('draft authority is refused when no league is configured at all', async () => {
  const { service } = harness({ prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null },
    sleeper: { getUserLeagues: async () => [league('L1', 'A'), league('L2', 'B')] } });
  await assert.rejects(() => service.liveDraft(), /SELECTION_REQUIRED|no league/i);
});

test('draft procedures still fail closed without preferences', async () => {
  const { service } = harness({ prefs: null });
  await assert.rejects(() => service.liveDraft(), PreferencesMissingError);
});

// --------------------------------------------------------------- sync guard

test('sync rejects an explicit leagueId that does not exist rather than falling back', async () => {
  const { service, prefs } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null },
    sleeper: { getUserLeagues: async () => [league('L1', 'Mine')] },
  });
  const before = JSON.stringify(prefs());

  await assert.rejects(
    () => service.sync({ sleeperUsername: 'terellwtf', season: '2026', leagueId: 'NOPE' }),
    /not available|not found|does not exist/i,
  );

  // The failed sync must leave the workspace exactly as it was. Falling back to
  // the only existing league would silently point this device at a league the
  // operator never asked for.
  assert.equal(JSON.stringify(prefs()), before, 'a rejected sync must not mutate preferences');
});

test('sync requires an explicit selection when multiple leagues exist', async () => {
  const { service } = harness({
    sleeper: { getUserLeagues: async () => [league('L1', 'A'), league('L2', 'B')] },
  });
  const result = await service.sync({ sleeperUsername: 'terellwtf', season: '2026' });
  assert.equal(result.status, 'SELECTION_REQUIRED');
  assert.equal(result.leagueId, null);
  assert.equal(result.leagues.length, 2);
});

test('sync auto-selects only when exactly one league exists', async () => {
  const { service, prefs } = harness({
    sleeper: { getUserLeagues: async () => [league('L1', 'Only')] },
  });
  const result = await service.sync({ sleeperUsername: 'terellwtf', season: '2026' });
  assert.equal(result.status, 'completed');
  assert.equal(result.leagueId, 'L1');
  assert.equal(prefs().leagueId, 'L1');
});

test('sync accepts an explicit leagueId that does exist', async () => {
  const { service, prefs } = harness({
    sleeper: { getUserLeagues: async () => [league('L1', 'A'), league('L2', 'B')] },
  });
  const result = await service.sync({ sleeperUsername: 'terellwtf', season: '2026', leagueId: 'L2' });
  assert.equal(result.status, 'completed');
  assert.equal(prefs().leagueId, 'L2');
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { createFantasyService, PreferencesMissingError, UnauthenticatedError } from './router.mjs';

const SLEEPER_USER = { user_id: 'u-123', username: 'terellwtf', display_name: 'Terell', avatar: null };
const LEAGUES = [{
  league_id: 'L1', name: 'Big Back Legends League', season: '2026',
  sport: 'nfl', status: 'pre_draft', total_rosters: 12, avatar: null,
}];

function harness({ session = { user: { id: 'local-operator' } }, prefs = null, sleeper = {} } = {}) {
  let stored = prefs;
  const calls = [];
  const service = createFantasyService({
    getSession: () => session,
    getPrefs: () => stored,
    setPrefs: (value) => { stored = value; },
    openaiApiKey: '',
    sleeper: {
      getUser: async (name) => { calls.push(['getUser', name]); return SLEEPER_USER; },
      getUserLeagues: async (id, season) => { calls.push(['getUserLeagues', id, season]); return LEAGUES; },
      getLeagueRosters: async () => [],
      getLeagueMatchups: async () => [],
      getLeagueTransactions: async () => [],
      getUserDrafts: async () => [],
      getNflWeek: async () => 1,
      ...sleeper,
    },
  });
  return { service, calls, prefs: () => stored };
}

test('every authenticated procedure refuses an anonymous caller', async () => {
  const { service } = harness({ session: null });
  for (const call of [
    () => service.preferences(),
    () => service.dashboard(),
    () => service.refresh(),
    () => service.intelligence(),
    () => service.liveDraft(),
    () => service.refreshDraft({ draftId: 'd1' }),
    () => service.sync({ sleeperUsername: 'x' }),
    () => service.askOmega({ question: 'hi' }),
    () => service.askDraftOmega({ draftId: 'd1', question: 'hi' }),
  ]) {
    await assert.rejects(call, UnauthenticatedError);
  }
  // auth.me is the one public read, and reports null rather than throwing.
  assert.equal(await service.me(), null);
});

test('data procedures fail closed until a workspace is configured', async () => {
  const { service } = harness();
  for (const call of [
    () => service.dashboard(),
    () => service.intelligence(),
    () => service.liveDraft(),
    () => service.refreshDraft({ draftId: 'd1' }),
  ]) {
    await assert.rejects(call, PreferencesMissingError);
  }
});

test('sync resolves the username to an immutable user_id and stores it per device', async () => {
  const { service, prefs } = harness();
  const result = await service.sync({ sleeperUsername: '  terellwtf  ', season: '2026' });

  assert.equal(result.status, 'completed');
  assert.equal(result.sleeperUser.user_id, 'u-123');
  assert.equal(result.leagueId, 'L1');
  assert.equal(prefs().sleeperUserId, 'u-123');
  // The username is stored as Sleeper reports it, not as the user typed it.
  assert.equal(prefs().sleeperUsername, 'terellwtf');
});

test('sync rejects a malformed season instead of silently defaulting', async () => {
  const { service } = harness();
  await assert.rejects(() => service.sync({ sleeperUsername: 'x', season: '26' }), /four-digit year/);
  await assert.rejects(() => service.sync({ sleeperUsername: '   ' }), /username is required/);
});

test('preferences declare device-local persistence rather than implying a server saved them', async () => {
  const { service } = harness({ prefs: { sleeperUserId: 'u-123', sleeperUsername: 'terellwtf', season: '2026', leagueId: 'L1' } });
  const prefs = await service.preferences();
  assert.equal(prefs.persistence, 'DEVICE_LOCAL');
  assert.equal(prefs.hasConfiguredSleeper, true);
});

test('dashboard reports live Sleeper state addressed by the stored user_id', async () => {
  const { service, calls } = harness({ prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' } });
  const dashboard = await service.dashboard();
  assert.equal(dashboard.freshness, 'LIVE');
  assert.deepEqual(dashboard.leagues, LEAGUES);
  assert.deepEqual(calls.at(-1), ['getUserLeagues', 'u-123', '2026']);
});

test('intelligence degrades truthfully when no league is selected', async () => {
  const { service } = harness({ prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null } });
  const intelligence = await service.intelligence();
  assert.equal(intelligence.matchup.label, 'provider-limited');
  assert.equal(intelligence.matchup.winProbability, null);
  assert.ok(intelligence.unresolved.some((u) => /No league is selected/.test(u)));
});

test('a failing sub-fetch degrades that section instead of failing the whole projection', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' },
    sleeper: {
      getLeagueRosters: async () => ([{ roster_id: 1, owner_id: 'u-123', players: ['1'], starters: ['1'], settings: {} }]),
      getLeagueMatchups: async () => { throw new Error('sleeper 503'); },
      getLeagueTransactions: async () => { throw new Error('sleeper 503'); },
    },
  });
  const intelligence = await service.intelligence();
  assert.equal(intelligence.players.rosters.length, 1, 'the section that succeeded is preserved');
  assert.equal(intelligence.waivers.market, null, 'the section that failed reports nothing, not a guess');
  assert.equal(intelligence.matchup.scoreDifferential, null);
});

test('liveDraft advertises the client-polling transport rather than the SSE runtime', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026' },
    sleeper: { getUserDrafts: async () => ([{ draft_id: 'd9', status: 'drafting', start_time: 5 }]) },
  });
  const live = await service.liveDraft();
  assert.equal(live.primaryDraftId, 'd9');
  assert.equal(live.transport, 'CLIENT_POLLING');
});

test('refreshDraft validates the draft id before reaching Sleeper', async () => {
  const { service } = harness({ prefs: { sleeperUserId: 'u-123', season: '2026' } });
  for (const draftId of ['', '   ', 'x'.repeat(65), 42, null]) {
    await assert.rejects(() => service.refreshDraft({ draftId }), /valid draftId/);
  }
});

test('askOmega answers league-wide questions deterministically with no key', async () => {
  const { service } = harness({ prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null } });
  const result = await service.askOmega({ question: 'Where do I stand?' });
  assert.equal(result.status, 'DETERMINISTIC_ONLY');
  assert.equal(result.recommendation, null);
  assert.equal(result.classification, 'CONTEXTUAL_INFERENCE');
});

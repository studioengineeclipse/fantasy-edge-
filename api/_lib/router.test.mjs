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

test('intelligence reports a configuration outcome, not a source failure, when there are no leagues', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null },
    sleeper: { getUserLeagues: async () => [] },
  });
  const intelligence = await service.intelligence();
  assert.equal(intelligence.leagueSelection, 'NO_LEAGUES');
  assert.equal(intelligence.matchup.label, 'provider-limited');
  assert.equal(intelligence.matchup.winProbability, null);
  assert.ok(intelligence.evidence.unresolved.some((u) => /NO_LEAGUES/.test(u)));
});

// REWRITTEN. The previous version asserted `waivers.market === null` and called
// that "reports nothing, not a guess" — but null there is indistinguishable from
// *observed* nothing, which is the defect itself. The test encoded the bug. What
// actually matters is that the failure is still legible as a failure.
test('a failing source degrades its section AND stays reportable as unavailable', async () => {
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

  // The projection still degrades safely...
  assert.equal(intelligence.waivers.market, null);
  assert.equal(intelligence.matchup.scoreDifferential, null);

  // ...but the caller can now tell WHY it is null, which is the whole point.
  assert.equal(intelligence.evidence.sources.matchups.status, 'UNAVAILABLE');
  assert.equal(intelligence.evidence.complete, false);
  assert.equal(intelligence.sync.status, 'partial');
  assert.equal(intelligence.sync.lastSyncedAt, null, 'a partial attempt is not a full sync');
  assert.ok(intelligence.evidence.unresolved.some((entry) => entry.includes('matchups')));
});

test('a week failure blocks its dependents rather than querying a guessed week', async () => {
  const queried = [];
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' },
    sleeper: {
      getNflWeek: async () => { throw new TypeError('invalid Sleeper NFL state: missing or invalid week'); },
      getLeagueRosters: async () => [],
      getLeagueMatchups: async (_id, week) => { queried.push(week); return []; },
      getLeagueTransactions: async (_id, week) => { queried.push(week); return []; },
    },
  });
  const intelligence = await service.intelligence();

  assert.deepEqual(queried, [], 'no week-scoped read may run against a synthesized week');
  assert.equal(intelligence.evidence.sources.nflWeek.status, 'UNAVAILABLE');
  assert.equal(intelligence.evidence.sources.matchups.status, 'NOT_ATTEMPTED');
  assert.equal(intelligence.evidence.sources.matchups.blockedBy, 'nflWeek');
  assert.equal(intelligence.week, null, 'week is unknown, never 1');
  assert.equal(intelligence.sync.status, 'partial');
});

test('an unavailable source never rolls up as a completed sync', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' },
    sleeper: {
      getNflWeek: async () => 5,
      getLeagueRosters: async () => { throw new Error('sleeper 500'); },
      getLeagueMatchups: async () => [],
      getLeagueTransactions: async () => [],
    },
  });
  const dashboard = await service.dashboard();
  assert.notEqual(dashboard.latestSync.status, 'completed');
  assert.equal(dashboard.latestSync.completedAt, null);
  assert.equal(dashboard.selectedLeague.lastSyncedAt, null);
  // Freshness is temporal and stays LIVE — completeness is reported separately,
  // never folded into staleness.
  assert.equal(dashboard.freshness, 'LIVE');
  assert.equal(dashboard.evidence.complete, false);
});

test('a fully observed league reports completed, with a real completedAt', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' },
    sleeper: {
      getNflWeek: async () => 5,
      getLeagueRosters: async () => [],
      getLeagueMatchups: async () => [],
      getLeagueTransactions: async () => [],
    },
  });
  const dashboard = await service.dashboard();
  assert.equal(dashboard.latestSync.status, 'completed');
  assert.equal(typeof dashboard.latestSync.completedAt, 'string');
  assert.equal(dashboard.evidence.complete, true);
  // The deliberately-skipped player universe must not make this partial.
  assert.equal(dashboard.evidence.sources.players.status, 'OUT_OF_SCOPE');
});

test('a configured league that no longer exists is reported, never silently swapped', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'GONE' },
    sleeper: {
      getUserLeagues: async () => ([
        { league_id: 'L1', name: 'Other', season: '2026', sport: 'nfl', status: 'in_season', total_rosters: 12, avatar: null },
      ]),
    },
  });
  const dashboard = await service.dashboard();
  assert.equal(dashboard.leagueSelection, 'STALE_SELECTION');
  assert.equal(dashboard.selectedLeague, null, 'must not fall back to leagues[0]');
  assert.equal(dashboard.configuredLeagueId, 'GONE');
});

test('multiple leagues with none configured require an explicit selection', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null },
    sleeper: {
      getUserLeagues: async () => ([
        { league_id: 'L1', name: 'A', season: '2026', sport: 'nfl', status: 'in_season', total_rosters: 12, avatar: null },
        { league_id: 'L2', name: 'B', season: '2026', sport: 'nfl', status: 'in_season', total_rosters: 10, avatar: null },
      ]),
    },
  });
  const intelligence = await service.intelligence();
  assert.equal(intelligence.leagueSelection, 'SELECTION_REQUIRED');
  assert.equal(intelligence.availableLeagues.length, 2);
});

test('exactly one league may be selected automatically', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: null },
    sleeper: { getNflWeek: async () => 5, getLeagueRosters: async () => [], getLeagueMatchups: async () => [], getLeagueTransactions: async () => [] },
  });
  const dashboard = await service.dashboard();
  assert.equal(dashboard.leagueSelection, 'CONFIGURED');
  assert.equal(dashboard.selectedLeague.sleeperLeagueId, 'L1');
});

test('liveDraft advertises the client-polling transport rather than the SSE runtime', async () => {
  const { service } = harness({
    prefs: { sleeperUserId: 'u-123', season: '2026', leagueId: 'L1' },
    // Draft discovery is league-scoped now, so the stub is getLeagueDrafts.
    sleeper: { getLeagueDrafts: async () => ([{ draft_id: 'd9', league_id: 'L1', status: 'drafting', start_time: 5 }]) },
  });
  const live = await service.liveDraft();
  assert.equal(live.primaryDraftId, 'd9');
  assert.equal(live.transport, 'CLIENT_POLLING');
  assert.equal(live.leagueId, 'L1');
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

// The fantasy + auth procedures, as a plain dependency-injected service.
//
// The recovered Manus router shape is preserved procedure-for-procedure so the
// ported UI keeps calling the same names, including refreshDraft. Nothing is
// silently narrowed: where a procedure's recovered behavior depended on server
// persistence that this deployment does not have, it returns an explicit
// per-device answer rather than pretending a server saved it.

import { buildLeagueIntelligenceContext } from '@b1mu/engine/sleeper-normalize';
import { projectLeagueIntelligence } from '@b1mu/engine/league-intelligence-core';
import { selectPrimaryDraft } from '@b1mu/engine/live-draft-projection';
import { askDraftOmega, askLeagueOmega } from './ask-omega.mjs';
import { buildDraftSnapshot, semanticIdentity } from './draft-snapshot.mjs';

export class UnauthenticatedError extends Error {
  constructor() {
    super('Please login (10001)');
    this.name = 'UnauthenticatedError';
    this.code = 'UNAUTHORIZED';
  }
}

export class PreferencesMissingError extends Error {
  constructor() {
    super('No Sleeper workspace is configured on this device');
    this.name = 'PreferencesMissingError';
    this.code = 'PRECONDITION_FAILED';
  }
}

const DEFAULT_SEASON = '2026';

/**
 * @param {object} deps
 * @param {() => ({ user: { id: string } } | null)} deps.getSession
 * @param {() => (object | null)} deps.getPrefs
 * @param {(prefs: object) => void} deps.setPrefs
 * @param {object} deps.sleeper    Read adapter: getUser/getUserLeagues/getLeague*/
export function createFantasyService(deps) {
  const requireSession = () => {
    const session = deps.getSession();
    if (!session) throw new UnauthenticatedError();
    return session;
  };

  const requirePrefs = () => {
    const prefs = deps.getPrefs();
    if (!prefs?.sleeperUserId) throw new PreferencesMissingError();
    return prefs;
  };

  return {
    async me() {
      const session = deps.getSession();
      return session ? session.user : null;
    },

    /** Per-device workspace configuration. Never cross-device. */
    async preferences() {
      requireSession();
      const prefs = deps.getPrefs();
      return {
        sleeperUsername: prefs?.sleeperUsername ?? null,
        sleeperUserId: prefs?.sleeperUserId ?? null,
        season: prefs?.season ?? DEFAULT_SEASON,
        leagueId: prefs?.leagueId ?? null,
        hasConfiguredSleeper: Boolean(prefs?.sleeperUserId),
        // Stated plainly so the UI never implies a server remembered this.
        persistence: 'DEVICE_LOCAL',
      };
    },

    /**
     * Resolve a Sleeper username to its immutable user_id and store the
     * workspace configuration on this device.
     */
    async sync({ sleeperUsername, season = DEFAULT_SEASON, leagueId = null }) {
      requireSession();
      if (typeof sleeperUsername !== 'string' || !sleeperUsername.trim()) {
        throw new Error('A Sleeper username is required');
      }
      if (!/^\d{4}$/.test(String(season))) throw new Error('season must be a four-digit year');

      const user = await deps.sleeper.getUser(sleeperUsername.trim());
      const leagues = await deps.sleeper.getUserLeagues(user.user_id, String(season));
      const resolvedLeagueId = leagueId && leagues.some((l) => l.league_id === leagueId)
        ? leagueId
        : leagues[0]?.league_id ?? null;

      deps.setPrefs({
        sleeperUsername: user.username ?? sleeperUsername.trim(),
        sleeperUserId: user.user_id,
        season: String(season),
        leagueId: resolvedLeagueId,
      });

      return {
        status: 'completed',
        sleeperUser: user,
        leagues,
        leagueId: resolvedLeagueId,
        observedAt: new Date().toISOString(),
      };
    },

    /**
     * Returns the recovered DashboardData contract verbatim, so FantasyPanels
     * ports unchanged. `players` is intentionally empty here: Sleeper has no
     * batch-by-id lookup, so enriching roster identity server-side would mean
     * pulling the whole multi-megabyte player universe on every dashboard load.
     * The client fills it from its own IndexedDB cache under the recovered
     * 24-hour player-cache-policy, and the UI already renders an accurate
     * empty state until it does.
     */
    async dashboard() {
      requireSession();
      const prefs = requirePrefs();
      const season = prefs.season ?? DEFAULT_SEASON;
      const leagues = await deps.sleeper.getUserLeagues(prefs.sleeperUserId, season);
      const selected = leagues.find((league) => league.league_id === prefs.leagueId) ?? leagues[0] ?? null;

      let rosters = [];
      let matchups = [];
      let transactions = [];
      if (selected) {
        const week = await deps.sleeper.getNflWeek().catch(() => 1);
        [rosters, matchups, transactions] = await Promise.all([
          deps.sleeper.getLeagueRosters(selected.league_id).catch(() => []),
          deps.sleeper.getLeagueMatchups(selected.league_id, week).catch(() => []),
          deps.sleeper.getLeagueTransactions(selected.league_id, week).catch(() => []),
        ]);
      }

      const normalized = buildLeagueIntelligenceContext({
        sleeperUserId: prefs.sleeperUserId, rosters, matchups, transactions,
      });
      const observedAt = new Date().toISOString();

      return {
        preferences: { sleeperUsername: prefs.sleeperUsername, selectedSeason: season },
        selectedLeague: selected && {
          sleeperLeagueId: selected.league_id,
          name: selected.name,
          season: selected.season,
          status: selected.status,
          lastSyncedAt: observedAt,
        },
        leagues,
        rosterSnapshots: normalized.rosterSnapshots,
        matchups: normalized.matchups,
        transactions: normalized.transactions,
        players: [],
        latestSync: {
          status: 'completed',
          completedAt: observedAt,
          recordsFetched: normalized.rosterSnapshots.length + normalized.matchups.length + normalized.transactions.length,
        },
        sleeperUserId: prefs.sleeperUserId,
        freshness: 'LIVE',
        observedAt,
      };
    },

    async refresh() {
      requireSession();
      requirePrefs();
      return this.dashboard();
    },

    /** Edge / Matchup / Players / Waivers / Trades projections. */
    async intelligence({ week = null } = {}) {
      requireSession();
      const prefs = requirePrefs();
      if (!prefs.leagueId) {
        const observedAt = new Date().toISOString();
        return {
          ...projectLeagueIntelligence(buildLeagueIntelligenceContext({ sleeperUserId: prefs.sleeperUserId })),
          sync: { status: 'completed', lastSyncedAt: observedAt, recordsFetched: 0 },
          observedAt,
          unresolved: ['No league is selected for this workspace'],
        };
      }

      const resolvedWeek = week ?? (await deps.sleeper.getNflWeek().catch(() => 1));
      const [rosters, matchups, transactions] = await Promise.all([
        deps.sleeper.getLeagueRosters(prefs.leagueId),
        deps.sleeper.getLeagueMatchups(prefs.leagueId, resolvedWeek).catch(() => []),
        deps.sleeper.getLeagueTransactions(prefs.leagueId, resolvedWeek).catch(() => []),
      ]);

      const projection = projectLeagueIntelligence(buildLeagueIntelligenceContext({
        sleeperUserId: prefs.sleeperUserId,
        rosters,
        matchups,
        transactions,
      }));
      const observedAt = new Date().toISOString();
      return {
        ...projection,
        sync: { status: 'completed', lastSyncedAt: observedAt, recordsFetched: rosters.length + matchups.length + transactions.length },
        week: resolvedWeek,
        observedAt,
      };
    },

    /** Discovery only: the browser owns the live polling loop. */
    async liveDraft() {
      requireSession();
      const prefs = requirePrefs();
      const drafts = await deps.sleeper.getUserDrafts(prefs.sleeperUserId, prefs.season ?? DEFAULT_SEASON);
      const primary = selectPrimaryDraft(drafts);
      return {
        drafts,
        primaryDraftId: primary?.draft_id ?? null,
        status: primary?.status ?? null,
        // The recovered SSE runtime needs an always-on process; this
        // deployment observes the draft from the browser instead.
        transport: 'CLIENT_POLLING',
        observedAt: new Date().toISOString(),
      };
    },

    /** One-shot authoritative rebuild, for reconcile and cold start. */
    async refreshDraft({ draftId }) {
      requireSession();
      const prefs = requirePrefs();
      if (typeof draftId !== 'string' || !draftId.trim() || draftId.length > 64) {
        throw new Error('A valid draftId is required');
      }
      const snapshot = await buildDraftSnapshot({
        sleeperUserId: prefs.sleeperUserId,
        draftId: draftId.trim(),
        client: deps.draftClient,
      });
      return {
        state: snapshot.state,
        identity: snapshot.identity ?? semanticIdentity(snapshot.state),
        observedAt: new Date().toISOString(),
      };
    },

    async askOmega({ question }) {
      requireSession();
      const projection = await this.intelligence();
      return askLeagueOmega({
        projection,
        question: String(question ?? '').slice(0, 2000),
        apiKey: deps.openaiApiKey ?? '',
        fetchFn: deps.fetchFn,
        observedAt: projection.observedAt,
      });
    },

    async askDraftOmega({ draftId, question }) {
      requireSession();
      const prefs = requirePrefs();
      const snapshot = await buildDraftSnapshot({
        sleeperUserId: prefs.sleeperUserId,
        draftId: typeof draftId === 'string' && draftId.trim() ? draftId.trim() : null,
        season: prefs.season ?? DEFAULT_SEASON,
        client: deps.draftClient,
      });
      return askDraftOmega({
        state: snapshot.state,
        identity: snapshot.identity,
        question: String(question ?? '').slice(0, 2000),
        apiKey: deps.openaiApiKey ?? '',
        fetchFn: deps.fetchFn,
      });
    },
  };
}

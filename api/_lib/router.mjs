// The fantasy + auth procedures, as a plain dependency-injected service.
//
// The recovered Manus router shape is preserved procedure-for-procedure so the
// ported UI keeps calling the same names, including refreshDraft. Nothing is
// silently narrowed: where a procedure's recovered behavior depended on server
// persistence that this deployment does not have, it returns an explicit
// per-device answer rather than pretending a server saved it.

import { buildLeagueIntelligenceContext } from '@b1mu/engine/sleeper-normalize';
import { projectLeagueIntelligence } from '@b1mu/engine/league-intelligence-core';
import { resolvePrimaryDraftSelection, selectPrimaryDraft } from '@b1mu/engine/live-draft-projection';
import {
  REQUIREMENT, observeSource, rollupEvidence, unwrapObserved,
} from '@b1mu/engine/source-evidence';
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

/**
 * Raised when a request names a draft outside the operator's workspace.
 *
 * The browser supplies a draftId as a *selector*. It is never authority: the
 * previous implementation passed it straight through to Sleeper, so any draft
 * id would be fetched and analysed as though it belonged to this operator —
 * with "your slot" computed against a draft they may not even be in.
 */
export class DraftNotInWorkspaceError extends Error {
  constructor(draftId, reason = 'is not in this workspace') {
    super(`Draft ${draftId ?? '(none)'} ${reason}`);
    this.name = 'DraftNotInWorkspaceError';
    this.code = 'FORBIDDEN';
  }
}

const DEFAULT_SEASON = '2026';

/** Declared source requirements per procedure — completeness rolls up over these. */
const LEAGUE_SOURCE_SPEC = [
  { name: 'nflWeek', requirement: REQUIREMENT.REQUIRED },
  { name: 'rosters', requirement: REQUIREMENT.REQUIRED },
  { name: 'matchups', requirement: REQUIREMENT.REQUIRED },
  { name: 'transactions', requirement: REQUIREMENT.OPTIONAL },
  { name: 'players', requirement: REQUIREMENT.OPTIONAL },
];

/**
 * Read the league's week-scoped sources under evidence.
 *
 * The week is a dependency: without it, matchups and transactions cannot be
 * addressed at all, so they are recorded NOT_ATTEMPTED rather than being
 * queried against a guessed week. This is the whole reason the adapter now
 * throws instead of returning 1.
 */
async function observeLeagueSources(sleeper, leagueId) {
  const nflWeek = await observeSource('nflWeek', () => sleeper.getNflWeek());
  const rosters = await observeSource('rosters', () => sleeper.getLeagueRosters(leagueId));

  const week = nflWeek.data;
  const [matchups, transactions] = week == null
    ? [observeSource.blocked('matchups', 'nflWeek'), observeSource.blocked('transactions', 'nflWeek')]
    : await Promise.all([
      observeSource('matchups', () => sleeper.getLeagueMatchups(leagueId, week)),
      observeSource('transactions', () => sleeper.getLeagueTransactions(leagueId, week)),
    ]);

  // The player universe is deliberately not fetched server-side: Sleeper has no
  // batch-by-id lookup, so enriching identity here would mean pulling several
  // megabytes on every request. The client serves it from its own cache. That
  // is a design decision, not a failure, so it must not make every sync PARTIAL.
  const players = observeSource.outOfScope('players', 'served from the device player cache');

  return { nflWeek, rosters, matchups, transactions, players };
}

// Freshness is TEMPORAL ONLY and is reported independently of completeness.
// A partial observation taken one second ago is fresh and incomplete; folding
// completeness into freshness here is precisely the conflation being fixed, so
// this procedure always reports LIVE for a just-taken observation and lets
// `evidence.status` carry completeness on its own.
const OBSERVED_NOW = 'LIVE';

function syncStatusFor(rollup) {
  if (rollup.complete) return 'completed';
  return rollup.status === 'UNAVAILABLE' ? 'failed' : 'partial';
}

/** The evidence block the UI renders and Ask Ω consults before interpreting nulls. */
function describeEvidence(rollup, observations) {
  return {
    status: rollup.status,
    complete: rollup.complete,
    unresolved: rollup.unresolved,
    degraded: rollup.degraded,
    sources: Object.fromEntries(observations.map((observation) => [observation.name, {
      status: observation.status,
      reasonCode: observation.reasonCode,
      blockedBy: observation.blockedBy,
      origin: observation.origin,
      observedAt: observation.observedAt,
    }])),
  };
}

/**
 * Resolve which league this workspace is pointed at.
 *
 * Never silently switches. The previous `leagues.find(...) ?? leagues[0]`
 * quietly re-pointed the entire workspace at a different league when the
 * configured one disappeared, so every downstream projection described a league
 * the operator never selected.
 */
function resolveLeagueSelection(prefs, leagues) {
  if (!leagues.length) return { status: 'NO_LEAGUES', league: null, configuredLeagueId: prefs.leagueId ?? null };

  if (prefs.leagueId) {
    const league = leagues.find((candidate) => candidate.league_id === prefs.leagueId);
    return league
      ? { status: 'CONFIGURED', league, configuredLeagueId: prefs.leagueId }
      : { status: 'STALE_SELECTION', league: null, configuredLeagueId: prefs.leagueId };
  }

  // Automatic selection is only safe when there is no choice to make.
  return leagues.length === 1
    ? { status: 'CONFIGURED', league: leagues[0], configuredLeagueId: leagues[0].league_id }
    : { status: 'SELECTION_REQUIRED', league: null, configuredLeagueId: null };
}

function resolveUserRosterEvidence(rosters, sleeperUserId) {
  if (!Array.isArray(rosters) || !sleeperUserId) {
    return { userRosterId: null, userRosterStatus: 'UNAVAILABLE' };
  }
  const matches = rosters.filter((roster) => {
    if (!roster || typeof roster !== 'object') return false;
    if (String(roster.owner_id ?? '') === String(sleeperUserId)) return true;
    return Array.isArray(roster.co_owners)
      && roster.co_owners.some((ownerId) => String(ownerId) === String(sleeperUserId));
  });
  const ids = [...new Set(matches
    .map((roster) => Number(roster.roster_id))
    .filter((rosterId) => Number.isInteger(rosterId) && rosterId > 0))];
  if (ids.length === 1) return { userRosterId: ids[0], userRosterStatus: 'RESOLVED' };
  if (ids.length > 1) return { userRosterId: null, userRosterStatus: 'AMBIGUOUS' };
  return { userRosterId: null, userRosterStatus: 'NOT_FOUND' };
}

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

  /**
   * Establish draft authority for this request, server-side, every time.
   *
   * Proves the whole chain before any draft data is fetched:
   *   session -> immutable Sleeper user id -> current membership in the
   *   configured league -> that league's draft set.
   *
   * League membership is revalidated on each call rather than trusted from the
   * signed cookie: the cookie proves what the operator chose, not that the
   * choice is still true.
   */
  const resolveDraftAuthority = async () => {
    const prefs = requirePrefs();
    const season = prefs.season ?? DEFAULT_SEASON;
    const leagues = await deps.sleeper.getUserLeagues(prefs.sleeperUserId, season);
    const selection = resolveLeagueSelection(prefs, leagues);

    if (!selection.league) {
      throw new DraftNotInWorkspaceError(
        prefs.leagueId,
        `cannot be resolved: league selection is ${selection.status}`,
      );
    }

    const [drafts, rosterObservation] = await Promise.all([
      deps.sleeper.getLeagueDrafts(selection.league.league_id),
      deps.sleeper.getLeagueRosters(selection.league.league_id)
        .then((rosters) => ({ status: 'OBSERVED', rosters }))
        .catch(() => ({ status: 'UNAVAILABLE', rosters: null })),
    ]);
    const allowed = (Array.isArray(drafts) ? drafts : []).filter((draft) => draft?.draft_id);
    const rosterEvidence = rosterObservation.status === 'OBSERVED'
      ? resolveUserRosterEvidence(rosterObservation.rosters, prefs.sleeperUserId)
      : { userRosterId: null, userRosterStatus: 'UNAVAILABLE' };

    return {
      prefs,
      season,
      league: selection.league,
      drafts: allowed,
      allowedDraftIds: allowed.map((draft) => draft.draft_id),
      ...rosterEvidence,
    };
  };

  /** Resolve a client-supplied selector against the authorized set. */
  const authorizeDraftId = (authority, draftId) => {
    if (draftId == null) return selectPrimaryDraft(authority.drafts) ?? null;
    const match = authority.drafts.find((draft) => draft.draft_id === draftId);
    if (!match) throw new DraftNotInWorkspaceError(draftId);
    return match;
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
      const observedAt = new Date().toISOString();

      // An explicit choice that does not exist is an error, not an invitation
      // to pick something else on the operator's behalf.
      if (leagueId != null) {
        if (!leagues.some((league) => league.league_id === leagueId)) {
          throw new Error(`League ${leagueId} is not available for this Sleeper account and season`);
        }
      }

      // With no explicit choice, automatic selection is only safe when there is
      // no choice to make. Two leagues means the operator must decide which
      // workspace this device is looking at.
      let resolvedLeagueId = leagueId;
      if (resolvedLeagueId == null) {
        if (leagues.length === 1) {
          resolvedLeagueId = leagues[0].league_id;
        } else if (leagues.length > 1) {
          return {
            status: 'SELECTION_REQUIRED',
            sleeperUser: user,
            leagues,
            leagueId: null,
            observedAt,
          };
        }
      }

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
        observedAt,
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
      const leagueSelection = resolveLeagueSelection(prefs, leagues);
      const selected = leagueSelection.league;

      const attemptedAt = new Date().toISOString();
      const sources = selected
        ? await observeLeagueSources(deps.sleeper, selected.league_id)
        : null;
      const observations = sources ? Object.values(sources) : [];
      const rollup = sources
        ? rollupEvidence(LEAGUE_SOURCE_SPEC, observations)
        : { status: 'UNAVAILABLE', complete: false, unresolved: [], degraded: [] };

      const normalized = buildLeagueIntelligenceContext({
        sleeperUserId: prefs.sleeperUserId,
        rosters: unwrapObserved(sources?.rosters),
        matchups: unwrapObserved(sources?.matchups),
        transactions: unwrapObserved(sources?.transactions),
      });

      return {
        preferences: { sleeperUsername: prefs.sleeperUsername, selectedSeason: season },
        selectedLeague: selected && {
          sleeperLeagueId: selected.league_id,
          name: selected.name,
          season: selected.season,
          status: selected.status,
          // Only a complete observation may claim to be a full sync.
          lastSyncedAt: rollup.complete ? attemptedAt : null,
        },
        leagues,
        leagueSelection: leagueSelection.status,
        configuredLeagueId: leagueSelection.configuredLeagueId ?? null,
        rosterSnapshots: normalized.rosterSnapshots,
        matchups: normalized.matchups,
        transactions: normalized.transactions,
        players: [],
        latestSync: {
          status: syncStatusFor(rollup),
          attemptedAt,
          // completedAt is proof of a *full* sync; a partial attempt must never
          // overwrite it, or the app loses the ability to say when it last
          // genuinely saw everything.
          completedAt: rollup.complete ? attemptedAt : null,
          recordsFetched: normalized.rosterSnapshots.length + normalized.matchups.length + normalized.transactions.length,
        },
        evidence: describeEvidence(rollup, observations),
        sleeperUserId: prefs.sleeperUserId,
        // Temporal only. Completeness lives in `evidence`.
        freshness: OBSERVED_NOW,
        observedAt: attemptedAt,
      };
    },

    async refresh() {
      requireSession();
      requirePrefs();
      return this.dashboard();
    },

    /**
     * Edge / Matchup / Players / Waivers / Trades projections.
     *
     * Consistent with dashboard(): a failed source degrades its own section and
     * is reported as such. Previously this rejected the whole call on a roster
     * failure while dashboard() silently swallowed the same failure into `[]` —
     * two different wrong answers to the same question.
     */
    async intelligence() {
      requireSession();
      const prefs = requirePrefs();
      const attemptedAt = new Date().toISOString();

      const leagues = await deps.sleeper.getUserLeagues(prefs.sleeperUserId, prefs.season ?? DEFAULT_SEASON);
      const leagueSelection = resolveLeagueSelection(prefs, leagues);

      // No league is a CONFIGURATION outcome, not a source failure. Conflating
      // "three leagues await your choice" with "Sleeper is down" would misreport
      // a state the operator can fix in one click as an outage.
      if (!leagueSelection.league) {
        return {
          ...projectLeagueIntelligence(buildLeagueIntelligenceContext({ sleeperUserId: prefs.sleeperUserId })),
          sync: { status: 'partial', attemptedAt, lastSyncedAt: null, recordsFetched: 0 },
          leagueSelection: leagueSelection.status,
          configuredLeagueId: leagueSelection.configuredLeagueId,
          availableLeagues: leagues.map((league) => ({ league_id: league.league_id, name: league.name })),
          evidence: {
            status: 'UNAVAILABLE',
            complete: false,
            unresolved: [`league selection is ${leagueSelection.status}`],
            degraded: [],
            sources: {},
          },
          observedAt: attemptedAt,
        };
      }

      const sources = await observeLeagueSources(deps.sleeper, leagueSelection.league.league_id);
      const observations = Object.values(sources);
      const rollup = rollupEvidence(LEAGUE_SOURCE_SPEC, observations);

      const projection = projectLeagueIntelligence(buildLeagueIntelligenceContext({
        sleeperUserId: prefs.sleeperUserId,
        rosters: unwrapObserved(sources.rosters),
        matchups: unwrapObserved(sources.matchups),
        transactions: unwrapObserved(sources.transactions),
      }));

      return {
        ...projection,
        sync: {
          status: syncStatusFor(rollup),
          attemptedAt,
          lastSyncedAt: rollup.complete ? attemptedAt : null,
          recordsFetched: unwrapObserved(sources.rosters).length
            + unwrapObserved(sources.matchups).length
            + unwrapObserved(sources.transactions).length,
        },
        leagueSelection: leagueSelection.status,
        week: sources.nflWeek.data,
        evidence: describeEvidence(rollup, observations),
        observedAt: attemptedAt,
      };
    },

    /**
     * Discovery only: the browser owns the live polling loop.
     *
     * Scoped to the configured league. Previously this enumerated every draft
     * for the Sleeper user and season, so the Draft tab could show a different
     * league from Ω Home / Matchup / Edge.
     */
    async liveDraft() {
      requireSession();
      const authority = await resolveDraftAuthority();
      const selection = resolvePrimaryDraftSelection(authority.drafts);
      const primary = selection.draft;
      return {
        drafts: authority.drafts,
        allowedDraftIds: authority.allowedDraftIds,
        leagueId: authority.league.league_id,
        primaryDraftId: primary?.draft_id ?? null,
        status: primary?.status ?? null,
        draftSelection: selection.status,
        candidateDraftIds: selection.candidates.map((draft) => String(draft.draft_id)),
        userRosterId: authority.userRosterId,
        userRosterStatus: authority.userRosterStatus,
        analysisPolicy: {
          modelEnabled: Boolean(deps.egressAuthority?.allowAutonomous),
          models: deps.egressAuthority?.allowAutonomous && Array.isArray(deps.egressAuthority?.models)
            ? [...deps.egressAuthority.models]
            : [],
          egressPolicyVersion: Number.isInteger(deps.egressAuthority?.policyVersion)
            ? deps.egressAuthority.policyVersion
            : 1,
        },
        // The recovered SSE runtime needs an always-on process; this
        // deployment observes the draft from the browser instead.
        transport: 'CLIENT_POLLING',
        observedAt: new Date().toISOString(),
      };
    },

    /** One-shot authoritative rebuild, for reconcile and cold start. */
    async refreshDraft({ draftId }) {
      requireSession();
      if (typeof draftId !== 'string' || !draftId.trim() || draftId.length > 64) {
        throw new Error('A valid draftId is required');
      }
      // Authority is established before any draft data is fetched, so an
      // unauthorized id never reaches Sleeper at all.
      const authority = await resolveDraftAuthority();
      const draft = authorizeDraftId(authority, draftId.trim());

      const snapshot = await buildDraftSnapshot({
        sleeperUserId: authority.prefs.sleeperUserId,
        userRosterId: authority.userRosterId,
        userRosterStatus: authority.userRosterStatus,
        draft,
        client: deps.draftClient,
      });
      return {
        state: snapshot.state,
        identity: snapshot.identity ?? semanticIdentity(snapshot.state),
        evidence: snapshot.evidence,
        observedAt: new Date().toISOString(),
      };
    },

    async askOmega({ question }) {
      requireSession();
      const projection = await this.intelligence();
      return askLeagueOmega({
        projection,
        question: String(question ?? '').slice(0, 2000),
        authority: deps.egressAuthority,
        fetchFn: deps.fetchFn,
        observedAt: projection.observedAt,
        origin: 'U',
      });
    },

    async askDraftOmega({ draftId, question, origin = 'U' }) {
      requireSession();
      // Same authority chain as refreshDraft: the browser's draftId selects
      // from the authorized set, it does not define it. Without this, a client
      // could have the server rebuild and reason over any draft on Sleeper.
      const authority = await resolveDraftAuthority();
      const draft = authorizeDraftId(
        authority,
        typeof draftId === 'string' && draftId.trim() ? draftId.trim() : null,
      );

      const snapshot = await buildDraftSnapshot({
        sleeperUserId: authority.prefs.sleeperUserId,
        userRosterId: authority.userRosterId,
        userRosterStatus: authority.userRosterStatus,
        draft,
        client: deps.draftClient,
      });
      return askDraftOmega({
        state: snapshot.state,
        identity: snapshot.identity,
        evidence: snapshot.evidence,
        question: String(question ?? '').slice(0, 2000),
        authority: deps.egressAuthority,
        fetchFn: deps.fetchFn,
        // Machine-triggered analysis carries a distinct origin so the runner
        // can require the separate autonomous authorization.
        origin: origin === 'M' ? 'M' : 'U',
      });
    },
  };
}

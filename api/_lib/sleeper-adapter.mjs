// Read-only Sleeper adapter for the server-side procedures.
//
// Deliberately narrow: only the documented GET endpoints the projections need,
// each validated on the way in. Sleeper is an external provider, so a malformed
// payload must surface as a typed failure, never as a plausible-looking value.

const BASE = 'https://api.sleeper.app/v1';

export class SleeperReadError extends Error {
  constructor(status, endpoint, message) {
    super(message);
    this.name = 'SleeperReadError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

export function createSleeperAdapter({ fetchFn = fetch, timeoutMs = 8000 } = {}) {
  async function get(path) {
    const endpoint = `${BASE}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchFn(endpoint, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'b1mu-fantasy-edge/1.0' },
        signal: controller.signal,
      });
    } catch (error) {
      throw new SleeperReadError(0, endpoint, `Sleeper request failed: ${error instanceof Error ? error.name : 'unknown'}`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) throw new SleeperReadError(response.status, endpoint, `Sleeper responded with ${response.status}`);
    try {
      return await response.json();
    } catch {
      throw new SleeperReadError(response.status, endpoint, 'Sleeper returned invalid JSON');
    }
  }

  const asArray = (value, label) => {
    if (!Array.isArray(value)) throw new TypeError(`Sleeper ${label} response must be an array`);
    return value;
  };

  return {
    async getUser(usernameOrId) {
      const raw = await get(`/user/${encodeURIComponent(usernameOrId)}`);
      if (!raw || typeof raw !== 'object' || typeof raw.user_id !== 'string' || !raw.user_id) {
        throw new TypeError('Sleeper user response is missing user_id');
      }
      return {
        user_id: raw.user_id,
        username: typeof raw.username === 'string' ? raw.username : null,
        display_name: typeof raw.display_name === 'string' ? raw.display_name : null,
        avatar: typeof raw.avatar === 'string' ? raw.avatar : null,
      };
    },

    async getUserLeagues(userId, season) {
      const raw = asArray(await get(`/user/${encodeURIComponent(userId)}/leagues/nfl/${encodeURIComponent(season)}`), 'leagues');
      return raw.flatMap((league) => {
        if (!league || typeof league !== 'object') return [];
        if (typeof league.league_id !== 'string' || !league.league_id) return [];
        return [{
          league_id: league.league_id,
          name: typeof league.name === 'string' ? league.name : 'Unnamed league',
          season: String(league.season ?? season),
          sport: 'nfl',
          status: typeof league.status === 'string' ? league.status : 'unknown',
          total_rosters: Number.isInteger(league.total_rosters) ? league.total_rosters : 0,
          avatar: typeof league.avatar === 'string' ? league.avatar : null,
        }];
      });
    },

    getLeagueRosters: (leagueId) => get(`/league/${encodeURIComponent(leagueId)}/rosters`),
    getLeagueMatchups: (leagueId, week) => get(`/league/${encodeURIComponent(leagueId)}/matchups/${encodeURIComponent(week)}`),
    getLeagueTransactions: (leagueId, week) => get(`/league/${encodeURIComponent(leagueId)}/transactions/${encodeURIComponent(week)}`),
    getUserDrafts: (userId, season) => get(`/user/${encodeURIComponent(userId)}/drafts/nfl/${encodeURIComponent(season)}`),

    /**
     * Drafts belonging to one league — the authority source for draft
     * discovery. Scoping by league (rather than filtering the user's whole
     * seasonal draft list by convention) is what keeps the Draft tab pointed at
     * the same league as every other surface.
     */
    async getLeagueDrafts(leagueId) {
      const raw = await get(`/league/${encodeURIComponent(leagueId)}/drafts`);
      if (!Array.isArray(raw)) throw new TypeError('Sleeper league drafts response must be an array');
      return raw.filter((draft) => draft && typeof draft === 'object' && typeof draft.draft_id === 'string' && draft.draft_id);
    },

    /**
     * The current NFL week, or a typed failure.
     *
     * This deliberately has no fallback. It previously ended `? week : 1`,
     * which meant an HTTP-200 body with a missing or malformed week silently
     * became week 1 — and mid-season that renders week 1 matchups and
     * transactions as the current week. That is fabricated data, which is
     * strictly worse than absent data: callers cannot tell it is wrong.
     *
     * Throwing lets SourceEvidence mark nflWeek UNAVAILABLE and mark the reads
     * that depend on it NOT_ATTEMPTED blockedBy nflWeek.
     */
    async getNflWeek() {
      const state = await get('/state/nfl');
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new TypeError('invalid Sleeper NFL state: expected an object');
      }
      const week = state.week;
      if (typeof week !== 'number' || !Number.isInteger(week) || week <= 0) {
        throw new TypeError('invalid Sleeper NFL state: missing or invalid week');
      }
      return week;
    },
  };
}

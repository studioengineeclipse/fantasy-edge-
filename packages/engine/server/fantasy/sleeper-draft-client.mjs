const BASE_URL = 'https://api.sleeper.app/v1';
const ALLOWED_POSITIONS = new Set(['QB', 'RB', 'WR', 'TE']);

function requiredString(value, field, context) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`invalid Sleeper ${context}: missing ${field}`);
  }
  return value;
}

function finiteInteger(value, field, context, { min = 0 } = {}) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`invalid Sleeper ${context}: ${field} must be an integer >= ${min}`);
  }
  return n;
}

function normalizeDraft(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid Sleeper draft: expected object');
  const draft_id = requiredString(raw.draft_id, 'draft_id', 'draft');
  const status = requiredString(raw.status, 'status', 'draft');
  const type = requiredString(raw.type, 'type', 'draft');
  const season = requiredString(String(raw.season ?? ''), 'season', 'draft');
  if (!raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings)) throw new Error('invalid Sleeper draft: missing settings');
  const teams = finiteInteger(raw.settings.teams, 'settings.teams', 'draft', { min: 1 });
  const rounds = finiteInteger(raw.settings.rounds, 'settings.rounds', 'draft', { min: 1 });
  return {
    ...raw,
    draft_id,
    league_id: raw.league_id == null ? null : String(raw.league_id),
    status,
    type,
    season,
    settings: { ...raw.settings, teams, rounds },
  };
}

function normalizePick(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid Sleeper draft pick: expected object');
  const pick_no = finiteInteger(raw.pick_no, 'pick_no', 'draft pick', { min: 1 });
  const round = finiteInteger(raw.round, 'round', 'draft pick', { min: 1 });
  const draft_slot = finiteInteger(raw.draft_slot, 'draft_slot', 'draft pick', { min: 1 });
  const player_id = requiredString(String(raw.player_id ?? ''), 'player_id', 'draft pick');
  return {
    ...raw,
    draft_id: raw.draft_id == null ? null : String(raw.draft_id),
    pick_no,
    round,
    draft_slot,
    player_id,
    roster_id: raw.roster_id == null ? null : String(raw.roster_id),
    picked_by: raw.picked_by == null ? null : String(raw.picked_by),
  };
}

function normalizeTradedPick(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid Sleeper traded draft pick: expected object');
  return {
    ...raw,
    season: raw.season == null ? null : String(raw.season),
    round: finiteInteger(raw.round, 'round', 'traded draft pick', { min: 1 }),
    roster_id: raw.roster_id == null ? null : Number(raw.roster_id),
    owner_id: raw.owner_id == null ? null : Number(raw.owner_id),
    previous_owner_id: raw.previous_owner_id == null ? null : Number(raw.previous_owner_id),
  };
}

function normalizePlayerMap(raw, expectedPosition = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid Sleeper player map: expected object');
  const output = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const playerId = String(value.player_id ?? key ?? '').trim();
    if (!playerId) continue;
    const position = typeof value.position === 'string' ? value.position.toUpperCase() : null;
    if (expectedPosition && position && position !== expectedPosition) continue;
    output[playerId] = {
      ...value,
      player_id: playerId,
      position,
      fantasy_positions: Array.isArray(value.fantasy_positions) ? value.fantasy_positions.map(String) : [],
      team: typeof value.team === 'string' && value.team.trim() ? value.team : null,
      search_rank: Number.isFinite(Number(value.search_rank)) ? Number(value.search_rank) : null,
    };
  }
  return output;
}

export class SleeperDraftHttpError extends Error {
  constructor(status, endpoint) {
    super(`Sleeper draft request failed with HTTP ${status}`);
    this.name = 'SleeperDraftHttpError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

export class SleeperDraftClient {
  constructor({ fetchFn = globalThis.fetch, timeoutMs = 8000 } = {}) {
    if (typeof fetchFn !== 'function') throw new TypeError('SleeperDraftClient requires fetch');
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  async #get(path) {
    const endpoint = `${BASE_URL}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(endpoint, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new SleeperDraftHttpError(response.status, endpoint);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async getUserDrafts(userId, season) {
    const raw = await this.#get(`/user/${encodeURIComponent(userId)}/drafts/nfl/${encodeURIComponent(season)}`);
    if (!Array.isArray(raw)) throw new Error('invalid Sleeper drafts: expected array');
    return raw.map(normalizeDraft);
  }

  async getLeagueDrafts(leagueId) {
    const raw = await this.#get(`/league/${encodeURIComponent(leagueId)}/drafts`);
    if (!Array.isArray(raw)) throw new Error('invalid Sleeper drafts: expected array');
    return raw.map(normalizeDraft);
  }

  async getDraft(draftId) {
    return normalizeDraft(await this.#get(`/draft/${encodeURIComponent(draftId)}`));
  }

  async getDraftPicks(draftId) {
    const raw = await this.#get(`/draft/${encodeURIComponent(draftId)}/picks`);
    if (!Array.isArray(raw)) throw new Error('invalid Sleeper draft picks: expected array');
    return raw.map(normalizePick).sort((a, b) => a.pick_no - b.pick_no);
  }

  async getDraftTradedPicks(draftId) {
    const raw = await this.#get(`/draft/${encodeURIComponent(draftId)}/traded_picks`);
    if (!Array.isArray(raw)) throw new Error('invalid Sleeper traded draft picks: expected array');
    return raw.map(normalizeTradedPick);
  }

  async getActivePlayersByPosition(position) {
    const normalized = String(position ?? '').toUpperCase();
    if (!ALLOWED_POSITIONS.has(normalized)) throw new Error(`unsupported fantasy position ${normalized || '(empty)'}`);
    const raw = await this.#get(`/players/nfl?position=${encodeURIComponent(normalized)}&active=true`);
    return normalizePlayerMap(raw, normalized);
  }

  async getActiveFantasyPlayers() {
    const entries = await Promise.all([...ALLOWED_POSITIONS].map(async (position) => [position, await this.getActivePlayersByPosition(position)]));
    return Object.assign({}, ...entries.map(([, map]) => map));
  }
}

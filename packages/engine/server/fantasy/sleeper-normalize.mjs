// Adapts live Sleeper API responses into the normalized row shapes that
// projectLeagueIntelligence() consumes.
//
// Why this exists: in the recovered Manus app, Sleeper payloads were persisted
// to Postgres and dashboard-projection.ts reshaped the stored rows on the way
// out. This deployment has no database, so the same reshaping has to happen
// directly on the live responses. The field-by-field logic below mirrors
// projectStoredDashboardRows() so the projector sees identical inputs whether
// they arrive from a database or from the wire.
//
// Every field is validated rather than trusted: Sleeper is an external provider
// and a malformed payload must produce a missing field, never a fabricated one.

function parseRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function stringArray(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function pointsWithDecimal(settings) {
  const whole = finiteNumber(settings.fpts);
  if (whole === null) return null;
  const decimal = finiteNumber(settings.fpts_decimal);
  if (!Number.isInteger(decimal) || decimal < 0 || decimal > 99) return whole;
  const signedFraction = (whole < 0 ? -1 : 1) * (decimal / 100);
  return Math.round((whole + signedFraction) * 100) / 100;
}

/**
 * Sleeper `GET /league/{id}/rosters` -> roster snapshot rows.
 * @param {unknown} rosters
 */
export function normalizeRosters(rosters) {
  if (!Array.isArray(rosters)) return [];
  return rosters.flatMap((raw) => {
    const roster = parseRecord(raw);
    if (!roster) return [];
    const rosterId = finiteNumber(roster.roster_id);
    if (rosterId === null) return [];
    const settings = parseRecord(roster.settings) ?? {};
    return [{
      rosterId,
      ownerId: typeof roster.owner_id === 'string' ? roster.owner_id : null,
      coOwnerIds: stringArray(roster.co_owners),
      playerIds: stringArray(roster.players),
      starterIds: stringArray(roster.starters),
      record: {
        wins: finiteNumber(settings.wins),
        losses: finiteNumber(settings.losses),
        pointsFor: pointsWithDecimal(settings),
      },
    }];
  });
}

/**
 * Sleeper `GET /league/{id}/matchups/{week}` -> matchup rows.
 * @param {unknown} matchups
 */
export function normalizeMatchups(matchups) {
  if (!Array.isArray(matchups)) return [];
  return matchups.flatMap((raw) => {
    const matchup = parseRecord(raw);
    if (!matchup) return [];
    const rosterId = finiteNumber(matchup.roster_id);
    if (rosterId === null) return [];
    return [{
      rosterId,
      matchupId: finiteNumber(matchup.matchup_id),
      points: finiteNumber(matchup.points),
      starters: stringArray(matchup.starters),
      playerIds: stringArray(matchup.players),
    }];
  });
}

/**
 * Sleeper `GET /league/{id}/transactions/{week}` -> transaction rows.
 * `adds`/`drops` arrive as objects keyed by player_id; the projector wants the
 * key lists, matching the stored-row behavior.
 * @param {unknown} transactions
 */
export function normalizeTransactions(transactions) {
  if (!Array.isArray(transactions)) return [];
  return transactions.flatMap((raw) => {
    const transaction = parseRecord(raw);
    if (!transaction) return [];
    const transactionId = typeof transaction.transaction_id === 'string' ? transaction.transaction_id : null;
    if (!transactionId) return [];
    const settings = parseRecord(transaction.settings) ?? {};
    const adds = parseRecord(transaction.adds) ?? {};
    const drops = parseRecord(transaction.drops) ?? {};
    return [{
      transactionId,
      type: typeof transaction.type === 'string' ? transaction.type : 'unknown',
      status: typeof transaction.status === 'string' ? transaction.status : 'unknown',
      createdAt: finiteNumber(transaction.created),
      waiverBid: finiteNumber(settings.waiver_bid),
      adds: Object.keys(adds),
      drops: Object.keys(drops),
    }];
  });
}

/**
 * Assemble the full context object projectLeagueIntelligence() expects.
 * @param {{ sleeperUserId?: string | null, rosters?: unknown, matchups?: unknown, transactions?: unknown }} input
 */
export function buildLeagueIntelligenceContext(input = {}) {
  return {
    sleeperUserId: input.sleeperUserId == null ? null : String(input.sleeperUserId),
    rosterSnapshots: normalizeRosters(input.rosters),
    matchups: normalizeMatchups(input.matchups),
    transactions: normalizeTransactions(input.transactions),
  };
}

const PROVIDER_LIMITED = 'provider-limited';

function latestUnique(rows, keyOf) {
  const seen = new Set();
  const result = [];
  for (const row of rows ?? []) {
    const key = keyOf(row);
    if (key == null || seen.has(key)) continue;
    seen.add(key);
    result.push(row);
  }
  return result;
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : round((sorted[middle - 1] + sorted[middle]) / 2);
}

function faabMarket(transactions) {
  const bids = transactions
    .filter((transaction) => String(transaction.type).toLowerCase() === 'waiver' && String(transaction.status).toLowerCase() === 'complete')
    .map((transaction) => finite(transaction.waiverBid))
    .filter((value) => value != null);
  if (!bids.length) return null;
  return {
    sampleSize: bids.length,
    medianBid: median(bids),
    averageBid: round(bids.reduce((sum, bid) => sum + bid, 0) / bids.length),
    maxBid: Math.max(...bids),
    minBid: Math.min(...bids),
  };
}

export function projectLeagueIntelligence(context) {
  const rosterSnapshots = latestUnique(context.rosterSnapshots ?? [], (row) => Number(row.rosterId));
  const matchups = latestUnique(context.matchups ?? [], (row) => Number(row.rosterId));
  const transactions = latestUnique(context.transactions ?? [], (row) => String(row.transactionId));
  const sleeperUserId = context.sleeperUserId == null ? null : String(context.sleeperUserId);
  const rosterClaims = sleeperUserId
    ? rosterSnapshots.filter((roster) => String(roster.ownerId ?? '') === sleeperUserId
      || (Array.isArray(roster.coOwnerIds) && roster.coOwnerIds.some((id) => String(id) === sleeperUserId)))
    : [];
  const myRoster = rosterClaims.length === 1 ? rosterClaims[0] : null;
  const myMatchup = myRoster ? matchups.find((matchup) => Number(matchup.rosterId) === Number(myRoster.rosterId)) ?? null : null;
  const opponent = myMatchup?.matchupId == null
    ? null
    : matchups.find((matchup) => Number(matchup.matchupId) === Number(myMatchup.matchupId) && Number(matchup.rosterId) !== Number(myMatchup.rosterId)) ?? null;
  const myPoints = finite(myMatchup?.points);
  const opponentPoints = finite(opponent?.points);
  const scoreDifferential = myPoints != null && opponentPoints != null ? round(myPoints - opponentPoints) : null;
  const market = faabMarket(transactions);
  const recentTrades = transactions
    .filter((transaction) => String(transaction.type).toLowerCase() === 'trade')
    .slice(0, 12)
    .map((transaction) => ({
      transactionId: transaction.transactionId,
      status: transaction.status,
      createdAt: transaction.createdAt ?? null,
      adds: Array.isArray(transaction.adds) ? transaction.adds : [],
      drops: Array.isArray(transaction.drops) ? transaction.drops : [],
    }));

  const signals = [];
  if (scoreDifferential != null) {
    signals.push({
      type: scoreDifferential > 0 ? 'MATCHUP_LEAD' : scoreDifferential < 0 ? 'MATCHUP_TRAIL' : 'MATCHUP_TIED',
      value: scoreDifferential,
      unit: 'points',
      classification: 'OBSERVED_SCORE_DELTA',
    });
  }
  if (myRoster) {
    signals.push({
      type: 'ROSTER_DEPTH',
      value: Math.max(0, (myRoster.playerIds?.length ?? 0) - (myRoster.starterIds?.length ?? 0)),
      unit: 'bench_players',
      classification: 'OBSERVED_ROSTER_STATE',
    });
  }
  if (market) signals.push({ type: 'FAAB_MEDIAN_OBSERVED', value: market.medianBid, unit: 'faab', classification: 'OBSERVED_TRANSACTION_HISTORY' });
  if (recentTrades.length) signals.push({ type: 'RECENT_TRADE_COUNT', value: recentTrades.length, unit: 'transactions', classification: 'OBSERVED_TRANSACTION_HISTORY' });

  const status = context.latestSync?.status ?? 'not_configured';
  return {
    sync: {
      status,
      lastSyncedAt: context.selectedLeague?.lastSyncedAt ?? context.latestSync?.completedAt ?? null,
      recordsFetched: context.latestSync?.recordsFetched ?? 0,
    },
    edge: {
      label: signals.length ? 'OBSERVED_EDGE_SIGNALS' : PROVIDER_LIMITED,
      recommendation: null,
      signals,
      rationale: signals.length
        ? 'Observed Sleeper-native leverage signals are active. Player-level action recommendations still require validated projection/value/evidence inputs.'
        : 'No validated observed edge signals are available yet; projection/value evidence is not fabricated.',
    },
    matchup: {
      label: myMatchup ? 'OBSERVED_SCORE_STATE' : matchups.length ? 'OBSERVED_STATE' : PROVIDER_LIMITED,
      matchups: matchups.map((matchup) => ({ rosterId: matchup.rosterId, matchupId: matchup.matchupId, points: matchup.points })),
      myRosterId: myRoster?.rosterId ?? null,
      opponentRosterId: opponent?.rosterId ?? null,
      myPoints,
      opponentPoints,
      scoreDifferential,
      winProbability: null,
      rationale: scoreDifferential == null
        ? 'Observed matchup records are available where present; win probability remains unavailable without versioned player distributions.'
        : `Current observed score differential is ${scoreDifferential > 0 ? '+' : ''}${scoreDifferential}. This is live score state, not a win-probability forecast.`,
    },
    players: {
      label: rosterSnapshots.length ? 'OBSERVED_STATE' : PROVIDER_LIMITED,
      myRosterId: myRoster?.rosterId ?? null,
      rosters: rosterSnapshots.map((roster) => ({
        rosterId: roster.rosterId,
        playerIds: [...(roster.playerIds ?? [])],
        starterIds: [...(roster.starterIds ?? [])],
        playerCount: roster.playerIds?.length ?? 0,
        starterCount: roster.starterIds?.length ?? 0,
        record: roster.record,
      })),
      rationale: 'Roster identity, membership, starter counts, and records are observed Sleeper state; player values/projections remain separately evidence-gated.',
    },
    waivers: {
      label: market ? 'OBSERVED_FAAB_MARKET' : transactions.length ? 'OBSERVED_TRANSACTION_STATE' : PROVIDER_LIMITED,
      recentTransactions: transactions.map((transaction) => ({ transactionId: transaction.transactionId, type: transaction.type, status: transaction.status, waiverBid: transaction.waiverBid })),
      market,
      recommendation: null,
      rationale: market
        ? `FAAB reference is calculated from ${market.sampleSize} observed completed waiver bids. It is a league-market baseline, not a recommended bid for a specific player.`
        : 'Transaction history is visible where available; no player-specific FAAB recommendation is fabricated without value evidence.',
    },
    trades: {
      label: recentTrades.length ? 'OBSERVED_TRADE_ACTIVITY' : transactions.length ? 'OBSERVED_TRANSACTION_STATE' : PROVIDER_LIMITED,
      recentTrades,
      recommendation: null,
      rationale: recentTrades.length
        ? `${recentTrades.length} recent observed trade transaction${recentTrades.length === 1 ? '' : 's'} are available for league-activity context; bilateral player valuation remains evidence-gated.`
        : 'No recent observed trade activity is stored, and bilateral player valuation is not fabricated.',
    },
  };
}

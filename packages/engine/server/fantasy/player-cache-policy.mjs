const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export function shouldRefreshPlayerCache({ requestedCount, cachedCount, latestCacheAt, now = Date.now(), ttlMs = DEFAULT_TTL_MS }) {
  if (Number(requestedCount) <= 0) return false;
  if (Number(cachedCount) < Number(requestedCount)) return true;
  if (!latestCacheAt) return true;
  const stamp = new Date(latestCacheAt).getTime();
  if (!Number.isFinite(stamp)) return true;
  return Number(now) - stamp >= Number(ttlMs);
}

export function selectReferencedPlayers(playerMap, playerIds) {
  const result = [];
  for (const playerId of playerIds ?? []) {
    const payload = playerMap?.[playerId];
    if (payload && typeof payload === 'object') result.push({ playerId: String(playerId), payload });
  }
  return result;
}

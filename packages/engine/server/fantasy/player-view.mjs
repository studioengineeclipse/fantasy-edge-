function cleanText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function playerName(playerId, payload) {
  const fullName = cleanText(payload?.full_name);
  if (fullName) return fullName;
  const firstName = cleanText(payload?.first_name);
  const lastName = cleanText(payload?.last_name);
  const composed = [firstName, lastName].filter(Boolean).join(' ').trim();
  return composed || `Player ${playerId}`;
}

function playerPosition(payload) {
  const primary = cleanText(payload?.position);
  if (primary) return primary;
  const fantasyPositions = Array.isArray(payload?.fantasy_positions)
    ? payload.fantasy_positions.map(cleanText).filter(Boolean)
    : [];
  return fantasyPositions[0] ?? null;
}

export function projectPlayerRecords(playerMap) {
  if (!(playerMap instanceof Map)) return [];
  return Array.from(playerMap.entries(), ([playerId, payload]) => ({
    playerId,
    name: playerName(playerId, payload),
    position: playerPosition(payload),
    team: cleanText(payload?.team),
    injuryStatus: cleanText(payload?.injury_status),
    status: cleanText(payload?.status),
  }));
}

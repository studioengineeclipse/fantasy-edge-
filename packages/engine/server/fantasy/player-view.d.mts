export interface PlayerViewRecord {
  playerId: string;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  status: string | null;
}

export function projectPlayerRecords(playerMap: Map<string, Record<string, unknown>>): PlayerViewRecord[];

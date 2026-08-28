export declare function shouldRefreshPlayerCache(input: { requestedCount: number; cachedCount: number; latestCacheAt?: Date | string | null; now?: number; ttlMs?: number }): boolean;
export declare function selectReferencedPlayers(playerMap: Record<string, any>, playerIds: string[]): Array<{ playerId: string; payload: Record<string, unknown> }>;

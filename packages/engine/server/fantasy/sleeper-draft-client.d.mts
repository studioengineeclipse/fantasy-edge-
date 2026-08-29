export interface SleeperDraftClientOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export declare class SleeperDraftHttpError extends Error {
  status: number;
  endpoint: string;
  constructor(status: number, endpoint: string);
}

export declare class SleeperDraftClient {
  constructor(options?: SleeperDraftClientOptions);
  getUserDrafts(userId: string, season: string): Promise<any[]>;
  getLeagueDrafts(leagueId: string): Promise<any[]>;
  getDraft(draftId: string): Promise<any>;
  getDraftPicks(draftId: string): Promise<any[]>;
  getDraftTradedPicks(draftId: string): Promise<any[]>;
  getActivePlayersByPosition(position: 'QB'|'RB'|'WR'|'TE'): Promise<Record<string, any>>;
  getActiveFantasyPlayers(): Promise<Record<string, any>>;
}

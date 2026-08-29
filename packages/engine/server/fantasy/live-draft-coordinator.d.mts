export interface DraftCoordinatorConfig {
  userId: number;
  sleeperUserId: string;
  leagueId: string;
}
export interface DraftCoordinatorResult {
  armed: string[];
  failures: Array<{ userId: number | null; leagueId: string | null; error: string }>;
}
export class LiveDraftCoordinator {
  constructor(options?: {
    listConfiguredUsers: () => Promise<DraftCoordinatorConfig[]>;
    listLeagueDrafts: (leagueId: string) => Promise<any[]>;
    ensureRuntime: (input: { userId: number; sleeperUserId: string; draftId: string }) => Promise<unknown>;
    schedule?: (callback: () => void, intervalMs: number) => any;
    cancelSchedule?: (timer: any) => void;
    intervalMs?: number;
  });
  tick(): Promise<DraftCoordinatorResult>;
  start(): void;
  stop(): void;
}

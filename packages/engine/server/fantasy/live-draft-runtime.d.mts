export declare class LiveDraftRuntime {
  constructor(options: any);
  running: boolean;
  readonly subscriberCount: number;
  start(): Promise<any>;
  stop(): void;
  refreshNow(): Promise<any>;
  getSnapshot(): any;
  getEvents(): any[];
  getSourceHealth(): any;
  getStorageHealth(): any;
  exportCheckpoint(): any;
  hydrate(checkpoint: any): any;
  subscribe(listener: (message: any) => void, options?: { cursor?: any }): () => void;
  resume(cursor: any): any;
}
export declare class LiveDraftRegistry {
  constructor(options: { createRuntime: (input: any) => LiveDraftRuntime });
  getOrCreate(userId: string | number, draftId: string, context?: any): LiveDraftRuntime;
  get(userId: string | number, draftId: string): LiveDraftRuntime | null;
  stop(userId: string | number, draftId: string): void;
  stopAll(): void;
}

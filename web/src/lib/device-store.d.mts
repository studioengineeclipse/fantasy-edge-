export declare const DEVICE_CACHE_UNAVAILABLE: "DEVICE_CACHE_UNAVAILABLE";
export declare const LEGACY_STORES: readonly string[];

export interface Workspace {
  sleeperUserId: string | null;
  leagueId: string | null;
}

/** Writes and clears report their outcome; a refused write is never "persisted". */
export interface MutationResult {
  ok: boolean;
  reason: "DEVICE_CACHE_UNAVAILABLE" | null;
}

export interface ProjectionEnvelope<T = unknown> {
  workspace: Workspace;
  data: T;
}

export interface DeviceBackend {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  remove?(key: string): Promise<void>;
  clear(prefix: string): Promise<void>;
  keys?(): Promise<string[]>;
}

export interface DeviceStore {
  readPrivate<T = unknown>(workspace: Workspace | null, record: string): Promise<T | null>;
  writePrivate(workspace: Workspace | null, record: string, value: unknown): Promise<MutationResult>;
  readProjection<T = unknown>(workspace: Workspace | null): Promise<ProjectionEnvelope<T> | null>;
  writeProjection(workspace: Workspace | null, data: unknown): Promise<MutationResult>;
  appendHistory(workspace: Workspace | null, record: string, entry: unknown): Promise<MutationResult>;
  readHistory<T = unknown>(workspace: Workspace | null, record: string): Promise<T[]>;
  readQueue(workspace: Workspace | null, draftId: string): Promise<string[]>;
  writeQueue(workspace: Workspace | null, draftId: string, playerIds: string[]): Promise<MutationResult>;
  rotateWorkspace(from: Workspace | null, to: Workspace | null): Promise<MutationResult>;
  clearAllPrivate(): Promise<MutationResult>;
  readPlayerCache(position: string): Promise<Record<string, unknown> | null>;
  writePlayerCache(position: string, players: Record<string, unknown>): Promise<MutationResult>;
}

export declare function workspaceKey(workspace: Workspace | null, record: string): string;

export declare function migrateDeviceDatabase(
  db: {
    objectStoreNames: { contains(name: string): boolean };
    deleteObjectStore(name: string): void;
    createObjectStore(name: string): unknown;
  },
  store?: string,
): { removed: string[] };

export declare function createDeviceStore(options?: {
  backend?: DeviceBackend;
  now?: () => number;
  historyLimit?: number;
  playerTtlMs?: number;
}): DeviceStore;

export declare function createMemoryDeviceStore(options?: {
  now?: () => number;
  historyLimit?: number;
  playerTtlMs?: number;
}): DeviceStore;

export declare function createIndexedDbBackend(options?: {
  dbName?: string;
  store?: string;
}): DeviceBackend;

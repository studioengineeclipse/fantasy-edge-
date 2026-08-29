export interface AnalysisLeaseKey {
  workspace: string;
  draftId: string;
  analysisIdentity: string;
  policy: string;
}

export interface AnalysisLease {
  ownerInstanceId: string;
  leaseGeneration: number;
  acquiredAt: number;
  expiresAt: number | null;
  terminal?: { result: unknown; committedAt: number } | undefined;
}

export interface LeaseBackend {
  transact(key: string, mutate: (row: any) => any): Promise<any>;
  read(key: string): Promise<any>;
}

export interface LeaseStore {
  acquire(key: AnalysisLeaseKey): Promise<AnalysisLease | null>;
  commit(key: AnalysisLeaseKey, lease: AnalysisLease | null, result: unknown): Promise<boolean>;
  release(key: AnalysisLeaseKey, lease: AnalysisLease | null): Promise<void>;
  readTerminal(key: AnalysisLeaseKey): Promise<unknown | null>;
  isAnalysed(key: AnalysisLeaseKey): Promise<boolean>;
}

export declare function analysisPolicyFingerprint(policy?: {
  modelEnabled?: boolean;
  models?: readonly string[];
  egressPolicyVersion?: number;
}): string;

export declare function createMemoryLeaseBackend(): LeaseBackend;

export declare function createIndexedDbLeaseBackend(options?: {
  dbName?: string;
  store?: string;
}): LeaseBackend;

export declare function createLeaseStore(options: {
  backend: LeaseBackend;
  instanceId?: string;
  now?: () => number;
  ttlMs?: number;
}): LeaseStore;

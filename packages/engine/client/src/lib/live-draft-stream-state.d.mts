export type OmegaRunStatus = 'IDLE' | 'RECALCULATING' | 'READY' | 'ERROR';
export declare function nextOmegaRunStatus(current: OmegaRunStatus, message: any): OmegaRunStatus;

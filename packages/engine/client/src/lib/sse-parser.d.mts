export declare function createSseParser(onEvent: (event: { id: string | null; event: string; data: any }) => void): { push(chunk: string): void };
export declare function cursorFromDraftMessage(message: any): { sequence: number; stateVersion: number; eventHash: string | null; stateHash: string | null } | null;

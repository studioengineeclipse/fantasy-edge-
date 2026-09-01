export declare function selectPrimaryDraft(drafts: any[]): any | null;
export declare const DRAFT_SELECTION: Readonly<{ SELECTED: 'SELECTED'; NONE: 'NONE'; CONFLICT: 'CONFLICT' }>;
export declare function resolvePrimaryDraftSelection(drafts: any[]): { status: 'SELECTED' | 'NONE' | 'CONFLICT'; draft: any | null; candidates: any[] };
export declare function shouldRefreshDraftDiscovery(input: { observedDraftId: string | null; primaryDraftId: string | null; draftCompleted: boolean; status?: string | null; phase?: string | null }): boolean;
export declare function shouldRunDeepDraftAnalysis(materiality: string[]): boolean;
export declare function projectLiveFeed(state: any): any[];

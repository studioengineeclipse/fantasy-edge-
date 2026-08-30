export declare function selectPrimaryDraft(drafts: any[]): any | null;
export declare function shouldRefreshDraftDiscovery(input: { observedDraftId: string | null; primaryDraftId: string | null; draftCompleted: boolean; status?: string | null; phase?: string | null }): boolean;
export declare function shouldRunDeepDraftAnalysis(materiality: string[]): boolean;
export declare function projectLiveFeed(state: any): any[];

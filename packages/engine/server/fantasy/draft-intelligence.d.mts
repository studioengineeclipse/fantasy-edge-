export declare function buildLayer2DraftFinding(state: any): any;
export declare class DraftIntelligenceEngine {
  constructor(options?: { apiKey?: string; fetchFn?: typeof fetch; layer3Model?: string; layer1Model?: string });
  analyze(input: { state: any; question?: string | null; signal?: AbortSignal }): Promise<any>;
}

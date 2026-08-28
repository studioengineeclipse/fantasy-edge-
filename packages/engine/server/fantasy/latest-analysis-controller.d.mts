export declare class LatestAnalysisController {
  next(stateVersion: number): AbortController;
  isCurrent(stateVersion: number, controller: AbortController): boolean;
  clear(stateVersion: number, controller: AbortController): void;
  abort(): void;
}

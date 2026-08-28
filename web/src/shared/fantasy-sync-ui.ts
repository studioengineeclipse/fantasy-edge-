export type SyncUiStatus = "idle" | "running" | "completed" | "failed";

export type SyncUiEvent =
  | { type: "begin" }
  | { type: "success" }
  | { type: "failure" }
  | { type: "watchdog" }
  | { type: "reconcile"; persistedStatus?: string | null };

export function transitionSyncUiStatus(current: SyncUiStatus, event: SyncUiEvent): { status: SyncUiStatus; invalidateDashboard: boolean } {
  if (event.type === "begin") return { status: "running" as const, invalidateDashboard: false };
  if (event.type === "success") return { status: "completed" as const, invalidateDashboard: false };
  if (event.type === "failure" || event.type === "watchdog") return { status: "failed" as const, invalidateDashboard: true };
  if (current === "running" && (event.persistedStatus === "completed" || event.persistedStatus === "failed")) {
    return { status: event.persistedStatus, invalidateDashboard: false };
  }
  return { status: current, invalidateDashboard: false };
}

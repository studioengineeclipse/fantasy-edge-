// Recovered from the capsule, with one deliberate deviation: "partial".
//
// A sync can now finish having observed some required sources and not others.
// That is a terminal outcome — the attempt is over — so it must be reconcilable
// like "completed" and "failed". Without it here, a partial sync would leave the
// UI pinned in "running" forever, because the reconcile branch below only
// terminates on the two original statuses.
//
// Note this union is declared twice in the recovered source (also in
// fantasy-sync-policy.ts). Both are updated; a contract test asserts they agree,
// so the duplication cannot silently drift.

export type SyncUiStatus = "idle" | "running" | "completed" | "partial" | "failed";

export const TERMINAL_SYNC_STATUSES = ["completed", "partial", "failed"] as const;

export type SyncUiEvent =
  | { type: "begin" }
  | { type: "success" }
  | { type: "partial" }
  | { type: "failure" }
  | { type: "watchdog" }
  | { type: "reconcile"; persistedStatus?: string | null };

function isTerminal(status: unknown): status is "completed" | "partial" | "failed" {
  return typeof status === "string" && (TERMINAL_SYNC_STATUSES as readonly string[]).includes(status);
}

export function transitionSyncUiStatus(current: SyncUiStatus, event: SyncUiEvent): { status: SyncUiStatus; invalidateDashboard: boolean } {
  if (event.type === "begin") return { status: "running" as const, invalidateDashboard: false };
  if (event.type === "success") return { status: "completed" as const, invalidateDashboard: false };
  // Partial is a real outcome, not a failure: some required evidence is missing,
  // but what was observed is still valid and worth showing.
  if (event.type === "partial") return { status: "partial" as const, invalidateDashboard: false };
  if (event.type === "failure" || event.type === "watchdog") return { status: "failed" as const, invalidateDashboard: true };
  if (current === "running" && isTerminal(event.persistedStatus)) {
    return { status: event.persistedStatus, invalidateDashboard: false };
  }
  return { status: current, invalidateDashboard: false };
}

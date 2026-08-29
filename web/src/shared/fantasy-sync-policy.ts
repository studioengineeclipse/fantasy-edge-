// The recovered source declares this union twice; both copies must agree.
// See fantasy-sync-ui.ts for why "partial" exists. A contract test asserts the
// two declarations stay identical.
export type SyncUiStatus = "idle" | "running" | "completed" | "partial" | "failed";

export const FRESH_SYNC_WINDOW_MS = 5 * 60 * 1000;

export function shouldAttemptLoginRefresh(input: {
  hasConfiguredSleeper: boolean;
  lastSyncedAt?: Date | string | null;
  hasSessionAttempted: boolean;
  now?: number;
}) {
  if (!input.hasConfiguredSleeper || input.hasSessionAttempted) return false;
  if (!input.lastSyncedAt) return true;
  const stamp = new Date(input.lastSyncedAt).getTime();
  return !Number.isFinite(stamp) || (input.now ?? Date.now()) - stamp >= FRESH_SYNC_WINDOW_MS;
}

export function canTriggerManualRefresh(status: SyncUiStatus) {
  return status !== "running";
}

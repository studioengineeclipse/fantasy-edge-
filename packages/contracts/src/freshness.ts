import type { Schema } from "./common.js";

export const FRESHNESS_STATES = ["LIVE", "STALE", "OFFLINE"] as const;
export type FreshnessState = (typeof FRESHNESS_STATES)[number];

export const FreshnessStateSchema: Schema<FreshnessState> = {
  parse(value: unknown): FreshnessState {
    if (typeof value !== "string" || !FRESHNESS_STATES.includes(value as FreshnessState)) {
      throw new TypeError("freshness must be LIVE, STALE, or OFFLINE");
    }
    return value as FreshnessState;
  },
};

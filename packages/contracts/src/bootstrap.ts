import { asIsoDateTimeOrNull, asRecord, type Schema } from "./common.js";
import { FreshnessStateSchema, type FreshnessState } from "./freshness.js";
import {
  SleeperLeagueSummarySchema,
  SleeperUserSchema,
  type SleeperLeagueSummary,
  type SleeperUser,
} from "./sleeper.js";

export interface RuntimeWarning {
  leagueId: string;
  code: "RUNTIME_INIT_FAILED";
}

export interface BootstrapState {
  sleeperUser: SleeperUser;
  leagues: SleeperLeagueSummary[];
  freshness: FreshnessState;
  observedAt: string | null;
  runtimeWarnings: RuntimeWarning[];
}

function parseRuntimeWarnings(value: unknown): RuntimeWarning[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError("BootstrapState.runtimeWarnings must be an array");
  return value.map((item) => {
    const row = asRecord(item, "BootstrapState.runtimeWarning");
    if (row.code !== "RUNTIME_INIT_FAILED") {
      throw new TypeError("BootstrapState.runtimeWarning.code must be RUNTIME_INIT_FAILED");
    }
    if (typeof row.leagueId !== "string" || row.leagueId.length === 0) {
      throw new TypeError("BootstrapState.runtimeWarning.leagueId must be a non-empty string");
    }
    return { leagueId: row.leagueId, code: row.code };
  });
}

export const BootstrapStateSchema: Schema<BootstrapState> = {
  parse(value: unknown): BootstrapState {
    const row = asRecord(value, "BootstrapState");
    if (!Array.isArray(row.leagues)) throw new TypeError("BootstrapState.leagues must be an array");
    const freshness = FreshnessStateSchema.parse(row.freshness);
    const observedAt = asIsoDateTimeOrNull(row.observedAt, "BootstrapState.observedAt");
    if (freshness === "LIVE" && observedAt === null) {
      throw new TypeError("LIVE bootstrap state requires observedAt");
    }
    return {
      sleeperUser: SleeperUserSchema.parse(row.sleeperUser),
      leagues: row.leagues.map((item) => SleeperLeagueSummarySchema.parse(item)),
      freshness,
      observedAt,
      runtimeWarnings: parseRuntimeWarnings(row.runtimeWarnings),
    };
  },
};

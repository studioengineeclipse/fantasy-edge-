import {
  asInteger,
  asNullableString,
  asRecord,
  asString,
  type Schema,
} from "./common.js";

export interface SleeperUser {
  user_id: string;
  username: string | null;
  display_name: string | null;
  avatar: string | null;
}

export const SleeperUserSchema: Schema<SleeperUser> = {
  parse(value: unknown): SleeperUser {
    const row = asRecord(value, "SleeperUser");
    return {
      user_id: asString(row.user_id, "SleeperUser.user_id"),
      username: asNullableString(row.username, "SleeperUser.username"),
      display_name: asNullableString(row.display_name, "SleeperUser.display_name"),
      avatar: asNullableString(row.avatar, "SleeperUser.avatar"),
    };
  },
};

export interface SleeperLeagueSummary {
  league_id: string;
  name: string;
  season: string;
  sport: "nfl";
  status: string;
  total_rosters: number;
  avatar: string | null;
}

export const SleeperLeagueSummarySchema: Schema<SleeperLeagueSummary> = {
  parse(value: unknown): SleeperLeagueSummary {
    const row = asRecord(value, "SleeperLeagueSummary");
    const sport = asString(row.sport, "SleeperLeagueSummary.sport");
    if (sport !== "nfl") throw new TypeError("SleeperLeagueSummary.sport must be nfl");
    const totalRosters = asInteger(row.total_rosters, "SleeperLeagueSummary.total_rosters");
    if (totalRosters < 0) throw new TypeError("SleeperLeagueSummary.total_rosters must be nonnegative");
    return {
      league_id: asString(row.league_id, "SleeperLeagueSummary.league_id"),
      name: asString(row.name, "SleeperLeagueSummary.name"),
      season: asString(row.season, "SleeperLeagueSummary.season"),
      sport,
      status: asString(row.status, "SleeperLeagueSummary.status"),
      total_rosters: totalRosters,
      avatar: row.avatar === undefined ? null : asNullableString(row.avatar, "SleeperLeagueSummary.avatar"),
    };
  },
};

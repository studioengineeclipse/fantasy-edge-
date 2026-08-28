import {
  SleeperLeagueSummarySchema,
  SleeperUserSchema,
  type SleeperLeagueSummary,
  type SleeperUser,
} from "@b1mu/contracts";
import { SleeperHttpError } from "./errors.js";

const BASE = "https://api.sleeper.app/v1";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class SleeperClient {
  private readonly fetchFn: FetchLike;

  constructor(options: { fetchFn?: FetchLike } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async getUser(usernameOrId: string): Promise<SleeperUser> {
    return this.get(`/user/${encodeURIComponent(usernameOrId)}`, SleeperUserSchema.parse);
  }

  async getUserLeagues(userId: string, season: string): Promise<SleeperLeagueSummary[]> {
    return this.get(
      `/user/${encodeURIComponent(userId)}/leagues/nfl/${encodeURIComponent(season)}`,
      (value) => {
        if (!Array.isArray(value)) throw new TypeError("Sleeper leagues response must be an array");
        return value.map((item) => SleeperLeagueSummarySchema.parse(item));
      },
    );
  }

  private async get<T>(path: string, parse: (value: unknown) => T): Promise<T> {
    const endpoint = `${BASE}${path}`;
    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "b1mu-fantasy-edge/0.1",
        },
      });
    } catch (error) {
      throw new SleeperHttpError(0, endpoint, `Sleeper request failed before a response: ${error instanceof Error ? error.name : "unknown"}`);
    }
    if (!response.ok) {
      throw new SleeperHttpError(response.status, endpoint, `Sleeper request failed with ${response.status}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new SleeperHttpError(response.status, endpoint, "Sleeper returned invalid JSON");
    }
    return parse(payload);
  }
}

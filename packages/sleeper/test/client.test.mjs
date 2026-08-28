import test from "node:test";
import assert from "node:assert/strict";
import { SleeperClient, SleeperHttpError } from "@b1mu/sleeper";

test("SleeperClient resolves terellwtf through the documented user endpoint", async () => {
  const calls = [];
  const fetchFn = async (input, init) => {
    calls.push([String(input), init]);
    return new Response(JSON.stringify({
      user_id: "99",
      username: "terellwtf",
      display_name: "Terell",
      avatar: null,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new SleeperClient({ fetchFn });
  const user = await client.getUser("terellwtf");
  assert.equal(user.user_id, "99");
  assert.equal(calls[0][0], "https://api.sleeper.app/v1/user/terellwtf");
  assert.equal(calls[0][1].method, "GET");
});

test("SleeperClient exposes typed failures without response bodies or secrets", async () => {
  const client = new SleeperClient({ fetchFn: async () => new Response("private upstream body", { status: 503 }) });
  await assert.rejects(
    client.getUser("terellwtf"),
    (error) => error instanceof SleeperHttpError && error.status === 503 && !error.message.includes("private upstream body"),
  );
});

test("SleeperClient validates league summaries from the documented NFL endpoint", async () => {
  const fetchFn = async (input) => {
    assert.equal(String(input), "https://api.sleeper.app/v1/user/99/leagues/nfl/2026");
    return new Response(JSON.stringify([{
      league_id: "league-1",
      name: "Test League",
      season: "2026",
      sport: "nfl",
      status: "in_season",
      total_rosters: 12,
      avatar: null,
    }]), { status: 200 });
  };
  const client = new SleeperClient({ fetchFn });
  const leagues = await client.getUserLeagues("99", "2026");
  assert.equal(leagues.length, 1);
  assert.equal(leagues[0].league_id, "league-1");
});

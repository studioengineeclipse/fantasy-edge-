import test from "node:test";
import assert from "node:assert/strict";
import {
  BootstrapStateSchema,
  FRESHNESS_STATES,
  SleeperUserSchema,
} from "@b1mu/contracts";

test("freshness states remain closed to LIVE/STALE/OFFLINE", () => {
  assert.deepEqual(FRESHNESS_STATES, ["LIVE", "STALE", "OFFLINE"]);
});

test("Sleeper user parsing preserves the stable user_id", () => {
  const user = SleeperUserSchema.parse({
    user_id: "12345678",
    username: "terellwtf",
    display_name: "Terell",
    avatar: null,
  });
  assert.equal(user.user_id, "12345678");
  assert.equal(user.username, "terellwtf");
});

test("LIVE bootstrap state requires an observation timestamp", () => {
  assert.throws(() => BootstrapStateSchema.parse({
    sleeperUser: { user_id: "123", username: "terellwtf", display_name: "Terell", avatar: null },
    leagues: [],
    freshness: "LIVE",
    observedAt: null,
  }), /LIVE bootstrap state requires observedAt/);
});

test('bootstrap state preserves runtime initialization warnings without weakening live Sleeper observation', () => {
  const state = BootstrapStateSchema.parse({
    sleeperUser: { user_id: '123', username: 'terellwtf', display_name: 'Terell', avatar: null },
    leagues: [],
    freshness: 'LIVE',
    observedAt: '2026-08-12T20:00:00.000Z',
    runtimeWarnings: [{ leagueId: 'league-1', code: 'RUNTIME_INIT_FAILED' }],
  });
  assert.deepEqual(state.runtimeWarnings, [{ leagueId: 'league-1', code: 'RUNTIME_INIT_FAILED' }]);
});

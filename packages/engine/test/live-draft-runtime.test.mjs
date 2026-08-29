import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveDraftRuntime, LiveDraftRegistry } from '../server/fantasy/live-draft-runtime.mjs';

const draftBase = {
  draft_id: 'd1', league_id: 'l1', type: 'snake', status: 'drafting', season: '2026', start_time: 1,
  settings: { teams: 4, rounds: 3, pick_timer: 60, slots_qb: 1, slots_rb: 1, slots_wr: 1, slots_te: 1 },
  draft_order: { u1: 1, u2: 2, u3: 3, u4: 4 },
  slot_to_roster_id: { '1': 1, '2': 2, '3': 3, '4': 4 },
};
const players = {
  p1: { player_id: 'p1', full_name: 'Player One', position: 'RB', fantasy_positions: ['RB'], team: 'BUF', status: 'Active', search_rank: 1 },
  p2: { player_id: 'p2', full_name: 'Player Two', position: 'WR', fantasy_positions: ['WR'], team: 'PHI', status: 'Active', search_rank: 2 },
};
function pick(n, id, slot, roster, position) {
  return { draft_id: 'd1', pick_no: n, round: 1, draft_slot: slot, roster_id: String(roster), player_id: id, picked_by: `u${roster}`, metadata: { position } };
}

function createHarness({ picks = [], draft = draftBase } = {}) {
  let currentPicks = [...picks];
  let currentDraft = { ...draft };
  const calls = { draft: 0, picks: 0, traded: 0, players: 0 };
  const client = {
    async getDraft() { calls.draft += 1; return structuredClone(currentDraft); },
    async getDraftPicks() { calls.picks += 1; return structuredClone(currentPicks); },
    async getDraftTradedPicks() { calls.traded += 1; return []; },
    async getActiveFantasyPlayers() { calls.players += 1; return structuredClone(players); },
  };
  const scheduled = [];
  const scheduler = {
    setTimeout(fn, ms) { const handle = { fn, ms, cleared: false }; scheduled.push(handle); return handle; },
    clearTimeout(handle) { if (handle) handle.cleared = true; },
  };
  return {
    client, calls, scheduled,
    setPicks(next) { currentPicks = [...next]; },
    setDraft(next) { currentDraft = { ...next }; },
    makeRuntime(extra = {}) {
      return new LiveDraftRuntime({ draftId: 'd1', sleeperUserId: 'u1', client, scheduler, playerCacheTtlMs: 60_000, ...extra });
    },
  };
}

test('runtime start is idempotent, loads source once, and schedules polling even with zero subscribers', async () => {
  const h = createHarness();
  const runtime = h.makeRuntime();
  const first = runtime.start();
  const second = runtime.start();
  assert.equal(first, second);
  await first;
  assert.equal(runtime.running, true);
  assert.equal(h.calls.draft, 1);
  assert.equal(h.calls.players, 1);
  assert.equal(h.scheduled.length, 1);
  assert.equal(h.scheduled[0].ms, 750);
  assert.equal(runtime.subscriberCount, 0);
  runtime.stop();
});

test('runtime emits factual pick events and advances state without requiring a connected client', async () => {
  const h = createHarness();
  const runtime = h.makeRuntime();
  await runtime.start();
  const previous = runtime.getSnapshot();
  h.setPicks([pick(1, 'p1', 1, 1, 'RB')]);
  await runtime.refreshNow();
  assert.equal(runtime.getEvents().length, 1);
  assert.equal(runtime.getEvents()[0].eventType, 'PICK_OBSERVED');
  assert.equal(runtime.getSnapshot().sequence, 1);
  assert.notEqual(runtime.getSnapshot().stateHash, previous.stateHash);
  assert.equal(runtime.subscriberCount, 0);
  runtime.stop();
});

test('runtime preserves last-good state and marks source degraded after a later source failure', async () => {
  const h = createHarness({ picks: [pick(1, 'p1', 1, 1, 'RB')] });
  let fail = false;
  const original = h.client.getDraftPicks;
  h.client.getDraftPicks = async (...args) => { if (fail) throw new Error('source unavailable'); return original(...args); };
  const runtime = h.makeRuntime();
  await runtime.start();
  const lastGood = runtime.getSnapshot();
  fail = true;
  const result = await runtime.refreshNow();
  assert.equal(result.stateHash, lastGood.stateHash);
  assert.equal(runtime.getSourceHealth().status, 'DEGRADED');
  assert.match(runtime.getSourceHealth().message, /source unavailable/i);
  runtime.stop();
});

test('subscribers receive snapshots and events, then can resume from an acknowledged cursor', async () => {
  const h = createHarness();
  const runtime = h.makeRuntime();
  await runtime.start();
  const messages = [];
  const unsubscribe = runtime.subscribe((message) => messages.push(message));
  assert.equal(messages[0].type, 'snapshot');
  h.setPicks([pick(1, 'p1', 1, 1, 'RB')]);
  await runtime.refreshNow();
  const eventMessage = messages.find((message) => message.type === 'event');
  assert.ok(eventMessage);
  const event = eventMessage.event;
  const resume = runtime.resume({ sequence: event.sequence, stateVersion: event.stateVersion, eventHash: event.postStateHash, stateHash: runtime.getSnapshot().stateHash });
  assert.deepEqual(resume, { mode: 'events', events: [] });
  unsubscribe();
  assert.equal(runtime.subscriberCount, 0);
  runtime.stop();
});

test('registry returns one runtime per user+draft key and does not create duplicate polling loops', async () => {
  const h = createHarness();
  const registry = new LiveDraftRegistry({ createRuntime: () => h.makeRuntime() });
  const a = registry.getOrCreate('user-1', 'd1');
  const b = registry.getOrCreate('user-1', 'd1');
  assert.equal(a, b);
  await Promise.all([a.start(), b.start()]);
  assert.equal(h.calls.draft, 1);
  assert.equal(h.scheduled.length, 1);
  registry.stopAll();
});

test('runtime can hydrate a verified checkpoint and restart without duplicating acknowledged draft events', async () => {
  const firstHarness = createHarness();
  const first = firstHarness.makeRuntime();
  await first.start();
  firstHarness.setPicks([pick(1, 'p1', 1, 1, 'RB')]);
  await first.refreshNow();
  const checkpoint = first.exportCheckpoint();
  first.stop();

  const secondHarness = createHarness({ picks: [pick(1, 'p1', 1, 1, 'RB')] });
  const second = secondHarness.makeRuntime();
  second.hydrate(checkpoint);
  await second.start();
  assert.equal(second.getEvents().length, 1);
  assert.equal(second.getSnapshot().sequence, 1);
  assert.equal(second.getEvents()[0].eventId, first.getEvents()[0].eventId);
  second.stop();
});

test('persistence failure is isolated from Sleeper source health and does not kill the live runtime', async () => {
  const h = createHarness();
  const runtime = h.makeRuntime({ onCommit: async () => { throw new Error('database write failed'); } });
  await runtime.start();
  assert.equal(runtime.running, true);
  assert.equal(runtime.getSourceHealth().status, 'LIVE');
  assert.equal(runtime.getStorageHealth().status, 'DEGRADED');
  assert.match(runtime.getStorageHealth().message, /database write failed/i);
  runtime.stop();
});

test('source failures keep the runtime alive with bounded backoff and successful recovery restores live cadence', async () => {
  const h = createHarness();
  let fail = false;
  const original = h.client.getDraftPicks;
  h.client.getDraftPicks = async (...args) => {
    if (fail) throw new Error('temporary Sleeper failure');
    return original(...args);
  };
  const runtime = h.makeRuntime();
  await runtime.start();
  assert.equal(h.scheduled[0].ms, 750);

  fail = true;
  await h.scheduled[0].fn();
  assert.equal(runtime.running, true);
  assert.equal(runtime.getSourceHealth().status, 'DEGRADED');
  assert.equal(h.scheduled[1].ms, 1500);

  fail = false;
  await h.scheduled[1].fn();
  assert.equal(runtime.getSourceHealth().status, 'LIVE');
  assert.equal(h.scheduled[2].ms, 750);
  runtime.stop();
});

test('material draft changes emit an immediate omega-status before asynchronous deep reasoning completes', async () => {
  const h = createHarness();
  let release;
  const deepResult = new Promise((resolve) => { release = resolve; });
  const runtime = h.makeRuntime({ onMaterialChange: async () => deepResult });
  await runtime.start();
  const messages = [];
  const unsubscribe = runtime.subscribe((message) => messages.push(message));
  messages.length = 0;

  h.setPicks([pick(1, 'p1', 1, 1, 'RB')]);
  await runtime.refreshNow();
  const status = messages.find((message) => message.type === 'omega-status');
  assert.ok(status);
  assert.equal(status.status, 'RECALCULATING');
  assert.equal(status.stateVersion, runtime.getSnapshot().stateVersion);

  release({ status: 'CONSENSUS_REACHED', recommendation: { playerId: 'p2', name: 'Player Two' } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(messages.find((message) => message.type === 'omega'));
  unsubscribe();
  runtime.stop();
});

test('an older asynchronous Omega result can never overwrite a newer draft-state recommendation', async () => {
  const h = createHarness();
  const pending = new Map();
  const runtime = h.makeRuntime({
    onMaterialChange: async ({ state }) => new Promise((resolve) => pending.set(state.stateVersion, resolve)),
  });
  await runtime.start();
  const messages = [];
  const unsubscribe = runtime.subscribe((message) => messages.push(message));
  messages.length = 0;

  h.setPicks([pick(1, 'p1', 1, 1, 'RB')]);
  await runtime.refreshNow();
  const v1 = runtime.getSnapshot().stateVersion;
  h.setPicks([pick(1, 'p1', 1, 1, 'RB'), pick(2, 'p2', 2, 2, 'WR')]);
  await runtime.refreshNow();
  const v2 = runtime.getSnapshot().stateVersion;
  assert.ok(v2 > v1);

  pending.get(v2)?.({ status: 'CONSENSUS_REACHED', recommendation: { playerId: 'p2', name: 'newer' } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  pending.get(v1)?.({ status: 'CONSENSUS_REACHED', recommendation: { playerId: 'p1', name: 'stale' } });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const omegaMessages = messages.filter((message) => message.type === 'omega');
  assert.equal(omegaMessages.length, 1);
  assert.equal(omegaMessages[0].stateVersion, v2);
  assert.equal(omegaMessages[0].omega.recommendation.name, 'newer');
  unsubscribe();
  runtime.stop();
});

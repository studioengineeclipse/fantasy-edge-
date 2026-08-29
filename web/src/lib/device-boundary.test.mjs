import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEVICE_CACHE_UNAVAILABLE,
  LEGACY_STORES,
  createMemoryDeviceStore,
  migrateDeviceDatabase,
  workspaceKey,
} from './device-store.mjs';
import {
  WORKSPACE_IDENTITY,
  admitsCachedProjection,
  loginRefreshKey,
  resolveWorkspaceIdentity,
  workspaceTransition,
} from './workspace-identity.mjs';

const WS_A = { sleeperUserId: 'u-1', leagueId: 'L1' };
const WS_B = { sleeperUserId: 'u-1', leagueId: 'L2' };
const WS_C = { sleeperUserId: 'u-2', leagueId: 'L1' };

// ------------------------------------------------------------- namespacing

test('workspace keys are namespaced by immutable user id and league', () => {
  assert.notEqual(workspaceKey(WS_A, 'dashboard'), workspaceKey(WS_B, 'dashboard'));
  assert.notEqual(workspaceKey(WS_A, 'dashboard'), workspaceKey(WS_C, 'dashboard'));
  assert.equal(workspaceKey(WS_A, 'dashboard'), workspaceKey({ ...WS_A }, 'dashboard'));
  assert.match(workspaceKey(WS_A, 'dashboard'), /u-1/);
});

test('one workspace cannot read another workspace cache', async () => {
  const store = createMemoryDeviceStore();
  await store.writePrivate(WS_A, 'dashboard', { league: 'A' });
  assert.deepEqual(await store.readPrivate(WS_B, 'dashboard'), null);
  assert.deepEqual(await store.readPrivate(WS_C, 'dashboard'), null);
  assert.deepEqual(await store.readPrivate(WS_A, 'dashboard'), { league: 'A' });
});

test('switching league rotates the previous workspace cache before it can be shown', async () => {
  const store = createMemoryDeviceStore();
  await store.writePrivate(WS_A, 'dashboard', { league: 'A' });
  await store.writePrivate(WS_A, 'sync', { status: 'completed' });

  await store.rotateWorkspace(WS_A, WS_B);

  assert.equal(await store.readPrivate(WS_A, 'dashboard'), null, 'the old workspace must not survive the switch');
  assert.equal(await store.readPrivate(WS_A, 'sync'), null);
  assert.equal(await store.readPrivate(WS_B, 'dashboard'), null, 'and the new one starts empty, not inherited');
});

// ------------------------------------------------------- Ω / sync history

test('sync receipts and Ω history are actually persisted and restored', async () => {
  // The README and receipt claimed this; only the dashboard capsule was ever
  // written. Nothing may claim persistence it does not perform.
  const store = createMemoryDeviceStore();
  await store.appendHistory(WS_A, 'sync', { status: 'completed', at: 1 });
  await store.appendHistory(WS_A, 'sync', { status: 'partial', at: 2 });
  await store.appendHistory(WS_A, 'leagueOmega', { answer: 'a', at: 1 });

  const restored = await store.readHistory(WS_A, 'sync');
  assert.equal(restored.length, 2);
  assert.equal(restored.at(-1).status, 'partial');
  assert.equal((await store.readHistory(WS_A, 'leagueOmega')).length, 1);
});

test('history is bounded rather than accumulating without limit', async () => {
  const store = createMemoryDeviceStore({ historyLimit: 3 });
  for (let index = 0; index < 10; index += 1) {
    await store.appendHistory(WS_A, 'sync', { at: index });
  }
  const restored = await store.readHistory(WS_A, 'sync');
  assert.equal(restored.length, 3);
  assert.equal(restored.at(-1).at, 9, 'the newest entries are the ones kept');
});

test('draft Ω history is keyed per draft within the workspace', async () => {
  const store = createMemoryDeviceStore();
  await store.appendHistory(WS_A, 'draft:d1:omega', { pick: 1 });
  assert.equal((await store.readHistory(WS_A, 'draft:d1:omega')).length, 1);
  assert.equal((await store.readHistory(WS_A, 'draft:d2:omega')).length, 0);
});

// --------------------------------------------------------------- clearing

test('logout clears every private record for the workspace', async () => {
  const store = createMemoryDeviceStore();
  await store.writePrivate(WS_A, 'dashboard', { league: 'A' });
  await store.appendHistory(WS_A, 'sync', { status: 'completed' });
  await store.appendHistory(WS_A, 'draft:d1:omega', { pick: 1 });
  await store.writeQueue(WS_A, 'd1', ['4034', '6794']);

  await store.clearAllPrivate();

  assert.equal(await store.readPrivate(WS_A, 'dashboard'), null);
  assert.deepEqual(await store.readHistory(WS_A, 'sync'), []);
  assert.deepEqual(await store.readHistory(WS_A, 'draft:d1:omega'), []);
  assert.deepEqual(await store.readQueue(WS_A, 'd1'), [], 'the draft queue is private state too');
});

test('the draft queue lives in the private class, not outside it', async () => {
  // It was in localStorage under b1mu.draft.queue.*, entirely outside
  // clearPrivateCaches() — so a shortlist of targeted players survived logout.
  const store = createMemoryDeviceStore();
  await store.writeQueue(WS_A, 'd1', ['4034']);
  assert.deepEqual(await store.readQueue(WS_A, 'd1'), ['4034']);
  await store.clearAllPrivate();
  assert.deepEqual(await store.readQueue(WS_A, 'd1'), []);
});

test('the LiveDraftOmega component no longer touches localStorage for the queue', () => {
  // The assertion is on USE, not on vocabulary: the comment explaining why the
  // queue moved off localStorage is documentation worth keeping, and a regex
  // that fails on it would be satisfied by deleting the explanation.
  const source = readFileSync(new URL('../components/LiveDraftOmega.tsx', import.meta.url), 'utf8');
  assert.ok(!/\blocalStorage\s*[.[]/.test(source), 'queue persistence must go through the private device store');
  assert.ok(!/window\s*\.\s*localStorage/.test(source));
  assert.ok(!/b1mu\.draft\.queue/.test(source));
  assert.match(source, /queueStore/, 'the queue must be read and written through the injected private store');
});

test('the cached projection is stamped with the workspace that produced it', async () => {
  // Admission is checked against the envelope, because the capsule survives in
  // React state across a workspace change even though the KEY it was read from
  // could not have been the wrong one.
  const store = createMemoryDeviceStore();
  await store.writeProjection(WS_A, { league: 'A' });
  const envelope = await store.readProjection(WS_A);
  assert.deepEqual(envelope.workspace, WS_A);
  assert.deepEqual(envelope.data, { league: 'A' });
  assert.equal(await store.readProjection(WS_B), null);
});

// -------------------------------------------------- identity before data

test('nothing private is readable before a session exists', () => {
  const identity = resolveWorkspaceIdentity({ user: null, prefs: null, prefsLoading: false });
  assert.equal(identity.status, WORKSPACE_IDENTITY.ANONYMOUS);
  assert.equal(identity.workspace, null);
  assert.equal(admitsCachedProjection(identity, { workspace: WS_A }), false);
});

test('a session alone is not enough — the workspace must be resolved first', () => {
  // The defect: the command center read the global capsule keyed on `user`
  // alone, before preferences said WHICH Sleeper account and league this is.
  const identity = resolveWorkspaceIdentity({ user: { id: 'op' }, prefs: undefined, prefsLoading: true });
  assert.equal(identity.status, WORKSPACE_IDENTITY.PENDING);
  assert.equal(identity.workspace, null);
  assert.equal(admitsCachedProjection(identity, { workspace: WS_A }), false,
    'a private cache cannot load before immutable workspace identity is known');
});

test('a signed-in operator with no Sleeper workspace configured has nothing private to load', () => {
  const identity = resolveWorkspaceIdentity({
    user: { id: 'op' },
    prefs: { sleeperUserId: null, leagueId: null },
    prefsLoading: false,
  });
  assert.equal(identity.status, WORKSPACE_IDENTITY.UNCONFIGURED);
  assert.equal(identity.workspace, null);
  assert.equal(admitsCachedProjection(identity, { workspace: WS_A }), false);
});

test('a resolved workspace admits only its own cached projection', () => {
  const identity = resolveWorkspaceIdentity({
    user: { id: 'op' },
    prefs: { sleeperUserId: 'u-1', leagueId: 'L1' },
    prefsLoading: false,
  });
  assert.equal(identity.status, WORKSPACE_IDENTITY.RESOLVED);
  assert.deepEqual(identity.workspace, { sleeperUserId: 'u-1', leagueId: 'L1' });
  assert.equal(admitsCachedProjection(identity, { workspace: WS_A }), true);
  assert.equal(admitsCachedProjection(identity, { workspace: WS_B }), false,
    'a workspace change cannot render the previous workspace during transition');
  assert.equal(admitsCachedProjection(identity, { workspace: WS_C }), false);
  assert.equal(admitsCachedProjection(identity, { workspace: null }), false,
    'an unlabelled capsule has no provable workspace, so it is not admitted');
});

test('a workspace change is an ordered transition, not a silent re-key', () => {
  const same = workspaceTransition(WS_A, { ...WS_A });
  assert.equal(same.rotate, false);

  const moved = workspaceTransition(WS_A, WS_B);
  assert.equal(moved.rotate, true);
  assert.deepEqual(moved.from, WS_A);
  assert.deepEqual(moved.to, WS_B);

  const signIn = workspaceTransition(null, WS_A);
  assert.equal(signIn.rotate, false, 'there is no previous workspace to clear on first resolution');
});

test('the login-refresh marker is namespaced by workspace, not by session user alone', () => {
  const a = loginRefreshKey({ status: WORKSPACE_IDENTITY.RESOLVED, workspace: WS_A });
  const b = loginRefreshKey({ status: WORKSPACE_IDENTITY.RESOLVED, workspace: WS_B });
  assert.notEqual(a, b, 'switching league must not inherit the previous workspace refresh marker');
  assert.equal(loginRefreshKey({ status: WORKSPACE_IDENTITY.PENDING, workspace: null }), null);
});

// ------------------------------------------------------- legacy migration

test('the superseded private object store is deleted, not orphaned, on upgrade', () => {
  // device-cache.ts opened the SAME database name at v1 with a `private_state`
  // store. Upgrading to the device-store schema without removing it would leave
  // private records on the device that logout no longer reaches.
  const present = new Set(['private_state', 'public_players']);
  const deleted = [];
  const created = [];
  const db = {
    objectStoreNames: { contains: (name) => present.has(name) },
    deleteObjectStore: (name) => { deleted.push(name); present.delete(name); },
    createObjectStore: (name) => { created.push(name); present.add(name); },
  };

  const result = migrateDeviceDatabase(db, 'device_records');

  assert.ok(deleted.includes('private_state'), 'orphaned private records are a leak, not a leftover');
  assert.deepEqual([...LEGACY_STORES].sort(), [...deleted].sort());
  assert.deepEqual(created, ['device_records']);
  assert.deepEqual(result.removed.sort(), [...deleted].sort());
});

test('migration is idempotent on a database that never held the legacy stores', () => {
  const present = new Set();
  const created = [];
  const db = {
    objectStoreNames: { contains: (name) => present.has(name) },
    deleteObjectStore: () => { throw new Error('nothing to delete'); },
    createObjectStore: (name) => { created.push(name); present.add(name); },
  };
  const first = migrateDeviceDatabase(db, 'device_records');
  const second = migrateDeviceDatabase(db, 'device_records');
  assert.deepEqual(first.removed, []);
  assert.deepEqual(second.removed, []);
  assert.deepEqual(created, ['device_records'], 'the store is created once and not recreated');
});

// ------------------------------------------------------- observable result

test('a storage failure is reported, never silently treated as persisted', async () => {
  const broken = createMemoryDeviceStore({
    backend: {
      read: async () => { throw new Error('IndexedDB unavailable'); },
      write: async () => { throw new Error('IndexedDB unavailable'); },
      clear: async () => { throw new Error('IndexedDB unavailable'); },
      keys: async () => { throw new Error('IndexedDB unavailable'); },
    },
  });

  const written = await broken.writePrivate(WS_A, 'dashboard', { league: 'A' });
  assert.equal(written.ok, false);
  assert.equal(written.reason, DEVICE_CACHE_UNAVAILABLE);

  const cleared = await broken.clearAllPrivate();
  assert.equal(cleared.ok, false, 'the app must not claim it cleared what it could not clear');
  assert.equal(cleared.reason, DEVICE_CACHE_UNAVAILABLE);

  // Reads still degrade to "nothing", because a cache miss is always safe.
  assert.equal(await broken.readPrivate(WS_A, 'dashboard'), null);
});

test('a successful write reports success explicitly', async () => {
  const store = createMemoryDeviceStore();
  const written = await store.writePrivate(WS_A, 'dashboard', { league: 'A' });
  assert.equal(written.ok, true);
  const cleared = await store.clearAllPrivate();
  assert.equal(cleared.ok, true);
});

// --------------------------------------------------------- public class

test('the public player cache survives logout', async () => {
  const store = createMemoryDeviceStore();
  await store.writePlayerCache('RB', { '4034': { name: 'A Back' } });
  await store.clearAllPrivate();
  assert.ok(await store.readPlayerCache('RB'), 'player metadata is not operator-specific');
});

test('the player cache expires on its own freshness policy', async () => {
  let clock = 1_000_000;
  const store = createMemoryDeviceStore({ now: () => clock, playerTtlMs: 1000 });
  await store.writePlayerCache('RB', { '4034': {} });
  assert.ok(await store.readPlayerCache('RB'));
  clock += 5000;
  assert.equal(await store.readPlayerCache('RB'), null, 'stale cached players are not served as fresh');
});

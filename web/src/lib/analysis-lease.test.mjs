import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analysisPolicyFingerprint,
  createLeaseStore,
  createMemoryLeaseBackend,
} from './analysis-lease.mjs';

const KEY = { workspace: 'u1:L1', draftId: 'd1', analysisIdentity: 'aaa', policy: 'deterministic-v1' };

function stores() {
  // One shared backend, two independent "tabs" — the real contention case.
  const backend = createMemoryLeaseBackend();
  return {
    backend,
    tabA: createLeaseStore({ backend, instanceId: 'tab-A', now: () => Date.now() }),
    tabB: createLeaseStore({ backend, instanceId: 'tab-B', now: () => Date.now() }),
  };
}

// ----------------------------------------------------------------- exclusion

test('a lease can be acquired when free', async () => {
  const { tabA } = stores();
  const lease = await tabA.acquire(KEY);
  assert.ok(lease);
  assert.equal(lease.ownerInstanceId, 'tab-A');
  assert.equal(lease.leaseGeneration, 1);
});

test('two tabs cannot hold the same lease at once', async () => {
  const { tabA, tabB } = stores();
  const first = await tabA.acquire(KEY);
  const second = await tabB.acquire(KEY);
  assert.ok(first);
  assert.equal(second, null, 'the second tab must be refused while the first holds the lease');
});

test('concurrent acquisition resolves to exactly one winner', async () => {
  // The check-then-act race: without an atomic transaction both tabs read
  // "free" and both proceed, and the board is analysed twice.
  const { tabA, tabB } = stores();
  const [a, b] = await Promise.all([tabA.acquire(KEY), tabB.acquire(KEY)]);
  const winners = [a, b].filter(Boolean);
  assert.equal(winners.length, 1, 'exactly one tab may win');
});

test('a different analysis identity is a different lease', async () => {
  const { tabA, tabB } = stores();
  assert.ok(await tabA.acquire(KEY));
  assert.ok(await tabB.acquire({ ...KEY, analysisIdentity: 'bbb' }));
});

test('a different workspace or draft is a different lease', async () => {
  const { tabA, tabB } = stores();
  assert.ok(await tabA.acquire(KEY));
  assert.ok(await tabB.acquire({ ...KEY, workspace: 'u1:L2' }));
  assert.ok(await tabB.acquire({ ...KEY, draftId: 'd2' }));
});

// -------------------------------------------------------------------- expiry

test('an expired lease can be taken over, with a new generation', async () => {
  const backend = createMemoryLeaseBackend();
  let clock = 1_000_000;
  const tabA = createLeaseStore({ backend, instanceId: 'tab-A', now: () => clock, ttlMs: 1000 });
  const tabB = createLeaseStore({ backend, instanceId: 'tab-B', now: () => clock, ttlMs: 1000 });

  const first = await tabA.acquire(KEY);
  assert.equal(first.leaseGeneration, 1);

  clock += 5000; // tab A suspended; its lease lapsed
  const second = await tabB.acquire(KEY);
  assert.ok(second, 'an expired lease must be reclaimable');
  assert.equal(second.leaseGeneration, 2, 'takeover mints a new generation');
});

// ------------------------------------------------------------------ fencing

test('a stale generation cannot commit after a newer one exists', async () => {
  const backend = createMemoryLeaseBackend();
  let clock = 1_000_000;
  const tabA = createLeaseStore({ backend, instanceId: 'tab-A', now: () => clock, ttlMs: 1000 });
  const tabB = createLeaseStore({ backend, instanceId: 'tab-B', now: () => clock, ttlMs: 1000 });

  const leaseA = await tabA.acquire(KEY);   // generation 1
  clock += 5000;                            // A suspends, lease expires
  const leaseB = await tabB.acquire(KEY);   // generation 2
  const committedB = await tabB.commit(KEY, leaseB, { result: 'from-B' });
  assert.equal(committedB, true);

  // A wakes up and tries to write its stale result.
  const committedA = await tabA.commit(KEY, leaseA, { result: 'from-A' });
  assert.equal(committedA, false, 'generation 1 must not overwrite generation 2');

  const terminal = await tabB.readTerminal(KEY);
  assert.equal(terminal.result, 'from-B', 'the newer generation owns the terminal state');
});

test('commit is refused for a lease this instance does not own', async () => {
  const { tabA, tabB } = stores();
  const lease = await tabA.acquire(KEY);
  assert.equal(await tabB.commit(KEY, lease, { result: 'stolen' }), false);
});

test('a released lease frees the slot without recording a terminal result', async () => {
  const { tabA, tabB } = stores();
  const lease = await tabA.acquire(KEY);
  await tabA.release(KEY, lease);
  assert.ok(await tabB.acquire(KEY), 'the slot is free again');
  assert.equal(await tabB.readTerminal(KEY), null, 'releasing is not completing');
});

// -------------------------------------------------------- terminal dedup

test('a committed identity is recognised as already analysed', async () => {
  const { tabA } = stores();
  const lease = await tabA.acquire(KEY);
  await tabA.commit(KEY, lease, { result: 'done' });
  assert.equal(await tabA.isAnalysed(KEY), true);
  assert.equal(await tabA.isAnalysed({ ...KEY, analysisIdentity: 'other' }), false);
});

test('an acquired-but-uncommitted identity is not yet analysed', async () => {
  const { tabA } = stores();
  await tabA.acquire(KEY);
  assert.equal(await tabA.isAnalysed(KEY), false, 'attempting is not completing');
});

// ------------------------------------------------------- policy fingerprint

test('policy fingerprint distinguishes deterministic from model-enabled', () => {
  const deterministic = analysisPolicyFingerprint({ modelEnabled: false, models: [], egressPolicyVersion: 1 });
  const modelled = analysisPolicyFingerprint({ modelEnabled: true, models: ['gpt-5.6-terra'], egressPolicyVersion: 1 });
  assert.notEqual(deterministic, modelled);
});

test('a board analysed deterministically stays eligible once models are enabled', async () => {
  // Otherwise enabling Gate C would silently suppress the first model analysis
  // of every board already seen deterministically.
  const { tabA } = stores();
  const deterministicKey = { ...KEY, policy: analysisPolicyFingerprint({ modelEnabled: false, models: [], egressPolicyVersion: 1 }) };
  const modelKey = { ...KEY, policy: analysisPolicyFingerprint({ modelEnabled: true, models: ['gpt-5.6-terra'], egressPolicyVersion: 1 }) };

  const lease = await tabA.acquire(deterministicKey);
  await tabA.commit(deterministicKey, lease, { result: 'deterministic' });

  assert.equal(await tabA.isAnalysed(deterministicKey), true);
  assert.equal(await tabA.isAnalysed(modelKey), false, 'a new policy is a new analysis subject');
  assert.ok(await tabA.acquire(modelKey));
});

test('an egress policy version bump also re-opens analysis', () => {
  const v1 = analysisPolicyFingerprint({ modelEnabled: true, models: ['m'], egressPolicyVersion: 1 });
  const v2 = analysisPolicyFingerprint({ modelEnabled: true, models: ['m'], egressPolicyVersion: 2 });
  assert.notEqual(v1, v2);
});

// -------------------------------------------------------------- resilience

test('a backend failure degrades to no-lease rather than throwing', async () => {
  // Storage can be unavailable (private windows, blocked site data). Losing
  // dedup is acceptable; crashing the draft room is not.
  const broken = {
    transact: async () => { throw new Error('IndexedDB unavailable'); },
    read: async () => { throw new Error('IndexedDB unavailable'); },
  };
  const store = createLeaseStore({ backend: broken, instanceId: 'tab-A' });
  assert.equal(await store.acquire(KEY), null);
  assert.equal(await store.isAnalysed(KEY), false);
  assert.equal(await store.readTerminal(KEY), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EVIDENCE_STATUS,
  REQUIREMENT,
  evidenceFingerprint,
  observeSource,
  rollupEvidence,
  unwrapObserved,
} from '../server/fantasy/source-evidence.mjs';

// ---------------------------------------------------------------- observation

test('a successful read is OBSERVED and carries its data', async () => {
  const observation = await observeSource('rosters', async () => [{ roster_id: 1 }]);
  assert.equal(observation.status, EVIDENCE_STATUS.OBSERVED);
  assert.deepEqual(observation.data, [{ roster_id: 1 }]);
  assert.equal(observation.reasonCode, null);
  assert.equal(typeof observation.observedAt, 'string');
});

test('an observed-empty read is OBSERVED with [] — not treated as missing', async () => {
  const observation = await observeSource('transactions', async () => []);
  assert.equal(observation.status, EVIDENCE_STATUS.OBSERVED);
  assert.deepEqual(observation.data, []);
});

test('a failed read is UNAVAILABLE with data null, never an empty array', async () => {
  const observation = await observeSource('matchups', async () => { throw new Error('boom'); });
  assert.equal(observation.status, EVIDENCE_STATUS.UNAVAILABLE);
  assert.equal(observation.data, null, 'failure must not masquerade as observed emptiness');
  assert.notDeepEqual(observation.data, []);
});

test('failures carry normalized reason codes, never raw exception strings', async () => {
  const transport = await observeSource('a', async () => { throw new TypeError('fetch failed'); });
  assert.equal(transport.reasonCode, 'TRANSPORT_FAILURE');

  const http = await observeSource('b', async () => {
    const error = new Error('Sleeper responded with 503');
    error.name = 'SleeperReadError';
    error.status = 503;
    throw error;
  });
  assert.equal(http.reasonCode, 'UPSTREAM_HTTP');

  const payload = await observeSource('c', async () => { throw new TypeError('response is missing week'); });
  assert.equal(payload.reasonCode, 'INVALID_PAYLOAD');

  // No raw message leaks into the reason code itself.
  for (const observation of [transport, http, payload]) {
    assert.ok(/^[A-Z_]+$/.test(observation.reasonCode), observation.reasonCode);
  }
});

test('a blocked source is NOT_ATTEMPTED and names its causal parent', () => {
  const blocked = observeSource.blocked('matchups', 'nflWeek');
  assert.equal(blocked.status, EVIDENCE_STATUS.NOT_ATTEMPTED);
  assert.equal(blocked.data, null);
  assert.equal(blocked.reasonCode, 'DEPENDENCY_UNAVAILABLE');
  assert.equal(blocked.blockedBy, 'nflWeek');
});

test('an out-of-scope source is deliberate, not a failure', () => {
  const skipped = observeSource.outOfScope('players', 'served from the device player cache');
  assert.equal(skipped.status, EVIDENCE_STATUS.OUT_OF_SCOPE);
  assert.equal(skipped.blockedBy, null);
});

test('unwrapObserved yields an array only for OBSERVED sources', async () => {
  assert.deepEqual(unwrapObserved(await observeSource('x', async () => [1])), [1]);
  assert.deepEqual(unwrapObserved(await observeSource('x', async () => { throw new Error('no'); })), []);
  // ...but the caller can still tell the difference, which is the whole point.
  const failed = await observeSource('x', async () => { throw new Error('no'); });
  assert.equal(failed.data, null);
  assert.equal(failed.status, EVIDENCE_STATUS.UNAVAILABLE);
});

// ------------------------------------------------------------------- rollup

const spec = [
  { name: 'rosters', requirement: REQUIREMENT.REQUIRED },
  { name: 'nflWeek', requirement: REQUIREMENT.REQUIRED },
  { name: 'matchups', requirement: REQUIREMENT.REQUIRED },
  { name: 'transactions', requirement: REQUIREMENT.OPTIONAL },
  { name: 'players', requirement: REQUIREMENT.OPTIONAL },
];

const observed = (name) => ({ name, status: EVIDENCE_STATUS.OBSERVED, data: [], reasonCode: null, blockedBy: null });
const unavailable = (name) => ({ name, status: EVIDENCE_STATUS.UNAVAILABLE, data: null, reasonCode: 'TRANSPORT_FAILURE', blockedBy: null });
const blocked = (name, by) => ({ name, status: EVIDENCE_STATUS.NOT_ATTEMPTED, data: null, reasonCode: 'DEPENDENCY_UNAVAILABLE', blockedBy: by });
const outOfScope = (name) => ({ name, status: EVIDENCE_STATUS.OUT_OF_SCOPE, data: null, reasonCode: null, blockedBy: null });

test('all REQUIRED observed rolls up OBSERVED', () => {
  const rollup = rollupEvidence(spec, [
    observed('rosters'), observed('nflWeek'), observed('matchups'),
    observed('transactions'), observed('players'),
  ]);
  assert.equal(rollup.status, 'OBSERVED');
  assert.equal(rollup.complete, true);
  assert.deepEqual(rollup.unresolved, []);
});

test('a REQUIRED source that is NOT_ATTEMPTED can never roll up complete', () => {
  // The dangerous case: nflWeek failed, so matchups was never attempted. Every
  // source that *was* attempted looks fine, but required evidence is missing.
  const rollup = rollupEvidence(spec, [
    observed('rosters'),
    unavailable('nflWeek'),
    blocked('matchups', 'nflWeek'),
    blocked('transactions', 'nflWeek'),
    outOfScope('players'),
  ]);
  assert.equal(rollup.complete, false);
  assert.notEqual(rollup.status, 'OBSERVED');
  assert.equal(rollup.status, 'PARTIAL');
  assert.ok(rollup.unresolved.some((entry) => entry.includes('nflWeek')));
  assert.ok(rollup.unresolved.some((entry) => entry.includes('matchups')));
});

test('OPTIONAL and OUT_OF_SCOPE sources do not make a complete procedure partial', () => {
  // The server deliberately does not fetch the player universe. That choice
  // must not pin every dashboard sync to PARTIAL forever.
  const rollup = rollupEvidence(spec, [
    observed('rosters'), observed('nflWeek'), observed('matchups'),
    unavailable('transactions'),
    outOfScope('players'),
  ]);
  assert.equal(rollup.complete, true, 'optional failure does not break required completeness');
  assert.equal(rollup.status, 'OBSERVED');
  // It is still reported, just not as a completeness failure.
  assert.ok(rollup.degraded.includes('transactions'));
});

test('no REQUIRED evidence at all rolls up UNAVAILABLE', () => {
  const rollup = rollupEvidence(spec, [
    unavailable('rosters'), unavailable('nflWeek'), blocked('matchups', 'nflWeek'),
  ]);
  assert.equal(rollup.status, 'UNAVAILABLE');
  assert.equal(rollup.complete, false);
});

// -------------------------------------------------------------- fingerprint

test('identical observations with different timestamps share one fingerprint', () => {
  // This is what makes autonomous dedup possible at all: a board polled every
  // 750ms must not produce a new analysis identity on every tick.
  const a = evidenceFingerprint([
    { name: 'picks', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: 'abc', observedAt: '2026-08-29T10:00:00.000Z' },
    { name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'DEVICE_CACHE', contentHash: 'def', freshnessClass: 'FRESH', fetchedAt: '2026-08-29T09:00:00.000Z' },
  ]);
  const b = evidenceFingerprint([
    { name: 'picks', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: 'abc', observedAt: '2026-08-29T10:00:12.500Z' },
    { name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'DEVICE_CACHE', contentHash: 'def', freshnessClass: 'FRESH', fetchedAt: '2026-08-29T09:30:00.000Z' },
  ]);
  assert.equal(a, b, 'wall-clock drift must not change the fingerprint');
});

test('a status transition changes the fingerprint', () => {
  const base = [{ name: 'tradedPicks', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: 'x' }];
  const gone = [{ name: 'tradedPicks', status: EVIDENCE_STATUS.UNAVAILABLE, origin: 'UPSTREAM', contentHash: null }];
  assert.notEqual(evidenceFingerprint(base), evidenceFingerprint(gone));
});

test('a freshness-class transition changes the fingerprint even with identical bytes', () => {
  const fresh = [{ name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'DEVICE_CACHE', contentHash: 'same', freshnessClass: 'FRESH' }];
  const stale = [{ name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'DEVICE_CACHE', contentHash: 'same', freshnessClass: 'STALE' }];
  assert.notEqual(evidenceFingerprint(fresh), evidenceFingerprint(stale));
});

test('cached evidence is not equivalent to a fresh upstream read of the same bytes', () => {
  const upstream = [{ name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: 'same', freshnessClass: 'FRESH' }];
  const cached = [{ name: 'players', status: EVIDENCE_STATUS.OBSERVED, origin: 'DEVICE_CACHE', contentHash: 'same', freshnessClass: 'FRESH' }];
  assert.notEqual(evidenceFingerprint(upstream), evidenceFingerprint(cached));
});

test('fingerprint is order-independent and stable', () => {
  const one = [
    { name: 'a', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: '1' },
    { name: 'b', status: EVIDENCE_STATUS.OBSERVED, origin: 'UPSTREAM', contentHash: '2' },
  ];
  assert.equal(evidenceFingerprint(one), evidenceFingerprint([...one].reverse()));
  assert.equal(evidenceFingerprint(one), evidenceFingerprint(one));
  assert.equal(evidenceFingerprint(one).length, 64);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  StateConflictError,
  applyDelta,
  createDelta,
  initializeLeagueState,
  restoreLeagueState,
} from '@b1mu/state';

test('ordered deltas replay to the same authoritative league state and retries are idempotent', async () => {
  const snapshot = await initializeLeagueState('league-123');
  const delta1 = await createDelta(snapshot, {
    eventId: 'evt-1',
    patch: { lastObservedAt: '2026-08-12T20:00:00.000Z' },
  });
  const state1 = await applyDelta(snapshot, delta1);
  const delta2 = await createDelta(state1, {
    eventId: 'evt-2',
    patch: { lastObservedAt: '2026-08-12T20:05:00.000Z' },
  });
  const state2 = await applyDelta(state1, delta2);

  const restored = await restoreLeagueState(snapshot, [delta1, delta2]);
  assert.deepEqual(restored, state2);

  const retried = await applyDelta(state2, delta2);
  assert.deepEqual(retried, state2);
});

test('out-of-order or checksum-divergent deltas are rejected before mutation', async () => {
  const snapshot = await initializeLeagueState('league-123');
  const delta1 = await createDelta(snapshot, {
    eventId: 'evt-1',
    patch: { lastObservedAt: '2026-08-12T20:00:00.000Z' },
  });
  const state1 = await applyDelta(snapshot, delta1);
  const delta2 = await createDelta(state1, {
    eventId: 'evt-2',
    patch: { lastObservedAt: '2026-08-12T20:05:00.000Z' },
  });

  await assert.rejects(
    () => applyDelta(snapshot, delta2),
    (error) => error instanceof StateConflictError && error.code === 'BASE_VERSION_MISMATCH',
  );

  const corrupted = { ...delta2, priorChecksum: 'sha256:corrupted' };
  await assert.rejects(
    () => applyDelta(state1, corrupted),
    (error) => error instanceof StateConflictError && error.code === 'PRIOR_CHECKSUM_MISMATCH',
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { nextOmegaRunStatus } from '../client/src/lib/live-draft-stream-state.mjs';

test('client exposes autonomous Omega recalculation immediately and clears it only on a terminal Omega event', () => {
  assert.equal(nextOmegaRunStatus('IDLE', { type: 'omega-status', status: 'RECALCULATING' }), 'RECALCULATING');
  assert.equal(nextOmegaRunStatus('RECALCULATING', { type: 'state' }), 'RECALCULATING');
  assert.equal(nextOmegaRunStatus('RECALCULATING', { type: 'omega' }), 'READY');
  assert.equal(nextOmegaRunStatus('RECALCULATING', { type: 'omega-error' }), 'ERROR');
});

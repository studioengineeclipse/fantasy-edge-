import test from 'node:test';
import assert from 'node:assert/strict';
import { LatestAnalysisController } from '../server/fantasy/latest-analysis-controller.mjs';

test('starting a newer live-draft analysis aborts the superseded controller and keeps only the latest current', () => {
  const coordinator = new LatestAnalysisController();
  const first = coordinator.next(11);
  assert.equal(first.signal.aborted, false);
  const second = coordinator.next(12);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  assert.equal(coordinator.isCurrent(11, first), false);
  assert.equal(coordinator.isCurrent(12, second), true);
});

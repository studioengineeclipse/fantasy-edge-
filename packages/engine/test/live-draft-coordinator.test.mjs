import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveDraftCoordinator } from '../server/fantasy/live-draft-coordinator.mjs';

test('server coordinator arms configured active drafts with zero connected clients and does not duplicate runtime startup', async () => {
  const armed = [];
  const coordinator = new LiveDraftCoordinator({
    listConfiguredUsers: async () => [{ userId: 7, sleeperUserId: 'u7', leagueId: 'l7' }],
    listLeagueDrafts: async () => [{ draft_id: 'd7', status: 'drafting', start_time: 100 }],
    ensureRuntime: async (input) => { armed.push(input); },
    schedule: () => 1,
    cancelSchedule: () => {},
  });

  await coordinator.tick();
  await coordinator.tick();
  assert.equal(armed.length, 1);
  assert.deepEqual(armed[0], { userId: 7, sleeperUserId: 'u7', draftId: 'd7' });
});

test('server coordinator ignores completed drafts and safely isolates one configured-user discovery failure', async () => {
  const armed = [];
  const coordinator = new LiveDraftCoordinator({
    listConfiguredUsers: async () => [
      { userId: 1, sleeperUserId: 'u1', leagueId: 'bad' },
      { userId: 2, sleeperUserId: 'u2', leagueId: 'good' },
    ],
    listLeagueDrafts: async (leagueId) => {
      if (leagueId === 'bad') throw new Error('source down');
      return [
        { draft_id: 'done', status: 'complete', start_time: 50 },
        { draft_id: 'upcoming', status: 'pre_draft', start_time: 200 },
      ];
    },
    ensureRuntime: async (input) => { armed.push(input); },
    schedule: () => 1,
    cancelSchedule: () => {},
  });

  const result = await coordinator.tick();
  assert.equal(result.failures.length, 1);
  assert.deepEqual(armed, [{ userId: 2, sleeperUserId: 'u2', draftId: 'upcoming' }]);
});

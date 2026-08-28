import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPlayerRecords } from '../server/fantasy/player-view.mjs';

test('cached Sleeper player payloads become compact player-first rows without leaking raw metadata', () => {
  const rows = projectPlayerRecords(new Map([
    ['p1', { player_id: 'p1', full_name: 'Alpha Runner', position: 'RB', team: 'BUF', injury_status: 'Questionable', metadata: { raw: true } }],
    ['p2', { player_id: 'p2', first_name: 'Beta', last_name: 'Wide', fantasy_positions: ['WR'], team: 'PHI', status: 'Active' }],
  ]));
  assert.deepEqual(rows, [
    { playerId: 'p1', name: 'Alpha Runner', position: 'RB', team: 'BUF', injuryStatus: 'Questionable', status: null },
    { playerId: 'p2', name: 'Beta Wide', position: 'WR', team: 'PHI', injuryStatus: null, status: 'Active' },
  ]);
  assert.equal(JSON.stringify(rows).includes('metadata'), false);
});

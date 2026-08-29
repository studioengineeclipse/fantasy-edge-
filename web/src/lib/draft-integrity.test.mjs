import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DraftIntegrityConflictError,
  DRAFT_HEALTH,
  analysisIdentity,
  createDraftObserver,
  identityMatches,
} from './draft-observer.mjs';

const PLAYERS = {
  100: { player_id: '100', full_name: 'A Back', position: 'RB', team: 'SF', search_rank: 1, status: 'active' },
  101: { player_id: '101', full_name: 'B Wide', position: 'WR', team: 'KC', search_rank: 2, status: 'active' },
  102: { player_id: '102', full_name: 'C Tight', position: 'TE', team: 'NE', search_rank: 3, status: 'active' },
};
const DRAFT = {
  draft_id: 'd1', league_id: 'L1', season: '2026', type: 'snake', status: 'drafting',
  settings: { teams: 2, rounds: 4, slots_rb: 1, slots_wr: 1 },
  draft_order: { 'user-me': 1 }, slot_to_roster_id: { 1: 1, 2: 2 },
};
const pick = (no, playerId, rosterId = 1, slot = 1) => ({
  draft_id: 'd1', pick_no: no, round: Math.ceil(no / 2), draft_slot: slot,
  roster_id: rosterId, player_id: playerId, metadata: { position: PLAYERS[playerId].position },
});

/**
 * Observer over a scripted sequence of pick-list READS.
 *
 * Queue-based on purpose: each fetchPicks call consumes the next entry and
 * clamps at the last. confirmReplacement() takes TWO independent readings, so a
 * helper that only advanced on an explicit caller step could never hand those
 * two reads different data — and the monotonic-extension cases would silently
 * compare a read against itself.
 *
 * So `pickSets` is the literal read sequence:
 *   observe()            -> 1 read
 *   confirmReplacement() -> 2 reads
 */
function scripted(pickSets, { tradedSets = null } = {}) {
  let read = 0;
  const at = (sets) => sets[Math.min(read, sets.length - 1)];
  const observer = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => {
      const picks = at(pickSets);
      read += 1;
      return picks;
    },
    // Traded picks are read in the same pass; index off the same cursor so a
    // reading stays internally consistent.
    fetchTradedPicks: async () => (tradedSets ? at(tradedSets) : []),
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');
  return { observer, reads: () => read };
}

// ------------------------------------------------------------ traded picks

test('traded picks are fetched and participate in board identity', async () => {
  const withNone = scripted([[]], { tradedSets: [[]] });
  const withTrade = scripted([[]], { tradedSets: [[{ season: '2026', round: 2, roster_id: 1, owner_id: 2, previous_owner_id: 1 }]] });

  const a = await withNone.observer.observe({ reconcile: false });
  const b = await withTrade.observer.observe({ reconcile: false });

  assert.notEqual(
    a.identity.semanticHash,
    b.identity.semanticHash,
    'traded picks feed semanticHash, so they must actually be read',
  );
});

test('an unavailable traded-picks read is not a verified board', async () => {
  const observer = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => [],
    fetchTradedPicks: async () => { throw new Error('sleeper 503'); },
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');
  const result = await observer.observe({ reconcile: false });

  assert.equal(result.verified, false, 'missing authority-critical evidence cannot be a verified board');
  assert.equal(result.evidence.sources.tradedPicks.status, 'UNAVAILABLE');
  // Crucially: not equivalent to an observed-empty traded-pick list.
  assert.notEqual(result.evidence.sources.tradedPicks.status, 'OBSERVED');
});

// --------------------------------------------------------- analysis identity

test('AnalysisIdentity is stable across polls of an unchanged board', async () => {
  const { observer } = scripted([[pick(1, '100')]]);
  const first = await observer.observe({ reconcile: false });
  const second = await observer.observe();
  const third = await observer.observe();

  // If evidence timestamps leaked into identity, these would all differ and
  // autonomous dedup would be impossible.
  assert.equal(analysisIdentity(first), analysisIdentity(second));
  assert.equal(analysisIdentity(second), analysisIdentity(third));
});

test('AnalysisIdentity changes when evidence status changes, even on identical content', async () => {
  const good = scripted([[pick(1, '100')]], { tradedSets: [[]] });
  const healthy = await good.observer.observe({ reconcile: false });

  const degradedObserver = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => [pick(1, '100')],
    fetchTradedPicks: async () => { throw new Error('sleeper 503'); },
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  degradedObserver.setDraftId('d1');
  const degraded = await degradedObserver.observe({ reconcile: false });

  assert.notEqual(
    analysisIdentity(healthy),
    analysisIdentity(degraded),
    'same picks observed under different evidence is not the same analysis subject',
  );
});

// ------------------------------------------------------------- IN_DOUBT

test('a conflicting pick raises a typed integrity conflict, distinct from transport failure', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')], // same pick_no, different player
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);
});

test('an integrity conflict retains the last verified board and does NOT adopt the replacement', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
  ]);
  const verified = await observer.observe({ reconcile: false });

  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
  assert.equal(
    observer.state.semanticHash,
    verified.state.semanticHash,
    'the disputed read must not silently become current state',
  );
  assert.equal(observer.disputed?.sequence, 1);
});

test('resume() reconciles rather than blindly adopting when a verified board exists', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
  ]);
  const verified = await observer.observe({ reconcile: false });

  // resume() used to clear state and call observe({reconcile:false}), so a
  // conflicting read was adopted wholesale and the board silently changed.
  await assert.rejects(() => observer.resume('d1'), DraftIntegrityConflictError);
  assert.equal(observer.state.semanticHash, verified.state.semanticHash);
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
});

test('a cold start with no verified board adopts directly', async () => {
  const { observer } = scripted([[pick(1, '100'), pick(2, '101', 2, 2)]]);
  const result = await observer.resume('d1');
  assert.equal(result.state.picks.length, 2);
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
});

// ------------------------------------------------- monotonic confirmation

test('two confirming reads that reproduce the verified board restore LIVE without replacement', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],       // transient bad read
    [pick(1, '100')],       // confirmation 1: original
    [pick(1, '100')],       // confirmation 2: original
  ]);
  const verified = await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'REAFFIRMED');
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
  assert.equal(observer.state.semanticHash, verified.state.semanticHash);
});

test('confirmation accepts a monotonic extension while still proving the disputed prefix', async () => {
  // A live draft advances between confirmation reads. Requiring byte-identical
  // reads would make confirmation impossible mid-draft; what must match is the
  // disputed historical prefix.
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],                                    // conflict at pick 1
    [pick(1, '101')],                                    // confirmation 1
    [pick(1, '101'), pick(2, '102', 2, 2)],              // confirmation 2: extends
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'CONFIRMED_PROVIDER_CORRECTION');
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
  assert.equal(observer.state.picks[0].playerId, '101', 'the corrected prefix is adopted');
  assert.equal(observer.state.picks.length, 2, 'the later extension is accepted too');

  // The recovery event is a real receipt, not a log line.
  assert.ok(outcome.event.previousVerifiedIdentity);
  assert.ok(outcome.event.disputedPrefix);
  assert.ok(outcome.event.confirmationAttempt1);
  assert.ok(outcome.event.confirmationAttempt2);
  assert.notEqual(
    outcome.event.confirmationAttempt1.observationId,
    outcome.event.confirmationAttempt2.observationId,
    'the two attempts must be distinguishable evidence, not one call twice',
  );
});

test('disagreeing confirmation reads leave the board IN_DOUBT', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
    [pick(1, '101')],
    [pick(1, '102')], // confirmations disagree with each other
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();
  assert.equal(outcome.recovery, 'UNRESOLVED');
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
});

test('Ω analysis is inadmissible while the board is IN_DOUBT', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  assert.equal(observer.admitsAnalysis(), false, 'no reasoning over a disputed board');
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
});

test('identity helpers still reject a stale or foreign observation', async () => {
  const { observer } = scripted([[pick(1, '100')]]);
  const result = await observer.observe({ reconcile: false });
  assert.equal(identityMatches(result.identity, { ...result.identity, sequence: 99 }), false);
  assert.equal(identityMatches(result.identity, result.identity), true);
});

// ---------------------------------------------------------------------------
// Ported from the original draft-observer suite, which this file supersedes.
// Its "resume drops local continuity and rebuilds from the provider" case is
// deliberately NOT carried over: unconditional adoption on resume was the
// defect, and test 7 above now asserts the opposite.
// ---------------------------------------------------------------------------

test('a new pick reports a reconciliation event alongside the identity change', async () => {
  const { observer } = scripted([[], [pick(1, '100')]]);
  await observer.observe({ reconcile: false });
  const second = await observer.observe();

  assert.equal(second.changed, true);
  assert.equal(second.events.length, 1, 'the audit trail of what changed must survive');
  assert.equal(second.events[0].eventType, 'PICK_OBSERVED');
  assert.equal(second.state.picks.length, 1);
});

test('an unchanged board reports no identity change and no events', async () => {
  const { observer } = scripted([[pick(1, '100')]]);
  await observer.observe({ reconcile: false });
  const again = await observer.observe();
  assert.equal(again.changed, false);
  assert.equal(again.events.length, 0);
});

test('poll cadence follows the recovered rule for each phase', async () => {
  const { observer } = scripted([[]]);
  await observer.observe({ reconcile: false });
  // 2 teams, user in slot 1, no picks yet -> on the clock.
  assert.equal(observer.state.userOnClock, true);
  assert.equal(observer.interval(), 750);

  const pre = createDraftObserver({
    fetchDraft: async () => ({ ...DRAFT, status: 'pre_draft' }),
    fetchPicks: async () => [],
    fetchTradedPicks: async () => [],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  pre.setDraftId('d1');
  await pre.observe({ reconcile: false });
  assert.equal(pre.interval(), 5000);
});

test('a transport failure preserves the last good board rather than blanking it', async () => {
  const { observer } = scripted([[pick(1, '100')]]);
  await observer.observe({ reconcile: false });
  const before = observer.identity;

  const degraded = observer.fail(new Error('sleeper 503'));
  assert.equal(degraded.degraded, true);
  assert.deepEqual(degraded.identity, before, 'last known board survives the failure');
  assert.equal(observer.lastError, 'sleeper 503');
  assert.equal(observer.health, DRAFT_HEALTH.DEGRADED);
});

test('a transport failure does not overwrite an existing IN_DOUBT state', async () => {
  // DEGRADED is a weaker claim than IN_DOUBT; a later network blip must not
  // downgrade a known integrity dispute into "just a connectivity problem".
  const { observer } = scripted([[pick(1, '100')], [pick(1, '101')]]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);

  observer.fail(new Error('sleeper 503'));
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT, 'integrity doubt outranks transport degradation');
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DraftIntegrityConflictError,
  DRAFT_HEALTH,
  analysisIdentity,
  createDraftObserver,
  createObserverPublicationFence,
  currentOmegaForIdentity,
  identityMatches,
  shouldRequestOmega,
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test('an observer publication fence rejects completions from a replaced observer', async () => {
  const fence = createObserverPublicationFence();
  const oldRead = deferred();
  const oldToken = fence.activate({ id: 'old' });
  const published = [];
  const oldCompletion = oldRead.promise.then(() => {
    if (fence.isCurrent(oldToken)) published.push('old');
  });

  const currentToken = fence.activate({ id: 'current' });
  oldRead.resolve();
  await oldCompletion;

  assert.deepEqual(published, [], 'a replaced observer cannot publish after its await completes');
  assert.equal(fence.isCurrent(currentToken), true);
  fence.invalidate(oldToken);
  assert.equal(fence.isCurrent(currentToken), true, 'old cleanup cannot invalidate the replacement');
  fence.invalidate(currentToken);
  assert.equal(fence.isCurrent(currentToken), false);
});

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
  assert.equal(observer.health, DRAFT_HEALTH.DEGRADED, 'a cold source failure is degraded, not an idle no-draft claim');
  assert.match(observer.lastError, /tradedPicks/);
  assert.ok(observer.interval() <= 5_000, 'cold recovery must retry promptly rather than waiting an idle minute');
  // Crucially: not equivalent to an observed-empty traded-pick list.
  assert.notEqual(result.evidence.sources.tradedPicks.status, 'OBSERVED');
});

test('a completed board is never admissible for another Omega recommendation', async () => {
  const completeDraft = { ...DRAFT, status: 'complete' };
  const completePlayers = Object.fromEntries(Array.from({ length: 8 }, (_, index) => {
    const playerId = `completed-${index + 1}`;
    return [playerId, {
      player_id: playerId,
      full_name: `Completed ${index + 1}`,
      position: 'RB',
      team: 'FA',
      search_rank: 100 + index,
      status: 'active',
    }];
  }));
  const snakeSlots = [1, 2, 2, 1, 1, 2, 2, 1];
  const allPicks = Array.from({ length: 8 }, (_, index) => {
    const no = index + 1;
    const slot = snakeSlots[index];
    return {
      draft_id: 'd1',
      pick_no: no,
      round: Math.ceil(no / 2),
      draft_slot: slot,
      roster_id: slot,
      player_id: `completed-${no}`,
      metadata: { position: 'RB' },
    };
  });
  const observer = createDraftObserver({
    fetchDraft: async () => completeDraft,
    fetchPicks: async () => allPicks,
    fetchTradedPicks: async () => [],
    fetchPlayers: async () => completePlayers,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');

  const result = await observer.observe({ reconcile: false });

  assert.equal(result.state.draftCompleted, true);
  assert.equal(result.wantsOmega, false);
  assert.equal(observer.admitsAnalysis(), false);
  assert.equal(shouldRequestOmega({ draftCompleted: true, userOnClock: true, materiality: ['NEW_PICK'] }), false);
});

test('an authorized observer rejects a fetched draft and picks that silently switch identity', async () => {
  const foreignDraft = { ...DRAFT, draft_id: 'foreign' };
  const observer = createDraftObserver({
    fetchDraft: async () => foreignDraft,
    fetchPicks: async () => [],
    fetchTradedPicks: async () => [],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');

  await assert.rejects(
    () => observer.observe({ reconcile: false }),
    (error) => error instanceof DraftIntegrityConflictError
      && /different draft|identity/i.test(error.message),
  );
  assert.equal(observer.state, null);
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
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

test('a malformed cold start enters IN_DOUBT and exposes no recommendation board', async () => {
  const { observer } = scripted([[pick(1, '100'), pick(3, '102')]]);

  await assert.rejects(
    () => observer.observe({ reconcile: false }),
    DraftIntegrityConflictError,
  );
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
  assert.equal(observer.state, null);
  assert.equal(observer.admitsAnalysis(), false);
});

test('a late older observation cannot rewind a newer published board', async () => {
  const oldPicks = deferred();
  const newPicks = deferred();
  let pickRead = 0;
  const observer = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => (pickRead++ === 0 ? oldPicks.promise : newPicks.promise),
    fetchTradedPicks: async () => [],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');

  const older = observer.observe({ reconcile: false });
  const newer = observer.observe({ reconcile: false });
  newPicks.resolve([pick(1, '100')]);
  const newResult = await newer;
  assert.equal(newResult.state.currentPickNo, 2);

  oldPicks.resolve([]);
  const oldResult = await older;
  assert.equal(oldResult.superseded, true);
  assert.equal(observer.state.currentPickNo, 2);
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
});

test('a late older source failure cannot downgrade newer LIVE health', async () => {
  const oldPicks = deferred();
  const newPicks = deferred();
  let pickRead = 0;
  const observer = createDraftObserver({
    fetchDraft: async () => DRAFT,
    fetchPicks: async () => (pickRead++ === 0 ? oldPicks.promise : newPicks.promise),
    fetchTradedPicks: async () => [],
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');

  const older = observer.observe({ reconcile: false });
  const newer = observer.observe({ reconcile: false });
  newPicks.resolve([pick(1, '100')]);
  await newer;
  oldPicks.reject(new Error('late stale failure'));
  const oldResult = await older;

  assert.equal(oldResult.superseded, true);
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
  assert.equal(observer.state.currentPickNo, 2);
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

test('confirmation compares canonical pick order rather than provider array order', async () => {
  const first = pick(1, '100');
  const second = pick(2, '101', 2, 2);
  const { observer } = scripted([
    [first, second],
    [pick(1, '102'), second], // transient conflict
    [second, first],          // same verified board, reversed provider order
    [first, second],          // same verified board, canonical provider order
  ]);
  const verified = await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'REAFFIRMED');
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
  assert.equal(observer.state.semanticHash, verified.state.semanticHash);
});

test('reaffirmation publishes a monotonic extension and its newest evidence', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],                                  // transient conflict
    [pick(1, '100')],                                  // verified prefix
    [pick(1, '100'), pick(2, '102', 2, 2)],            // same prefix, now extended
  ]);
  const verified = await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'REAFFIRMED');
  assert.equal(observer.state.picks.length, 2, 'a reaffirmed prefix must not discard a new pick');
  assert.ok(observer.state.stateVersion > verified.state.stateVersion, 'published state cannot rewind version');
  assert.equal(observer.evidence.attemptSeq, observer.publishedAttemptSeq);
  assert.equal(outcome.event.confirmationAttempt2.attemptSeq, observer.publishedAttemptSeq);
});

test('confirmation compares full pick authority rather than only pick number and player', async () => {
  const original = pick(1, '100', 1, 1);
  const correctedAuthority = pick(1, '100', 2, 1);
  const { observer } = scripted([
    [original],
    [pick(1, '101')],
    [correctedAuthority],
    [correctedAuthority],
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'CONFIRMED_PROVIDER_CORRECTION');
  assert.equal(observer.state.picks[0].rosterId, 2);
  assert.equal(observer.state.picks[0].draftSlot, 1);
});

test('malformed confirmation reads remain IN_DOUBT instead of escaping validation', async () => {
  const malformed = [pick(1, '100'), pick(3, '102')];
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
    malformed,
    malformed,
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  const outcome = await observer.confirmReplacement();

  assert.equal(outcome.recovery, 'UNRESOLVED');
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
  assert.equal(observer.state.picks.length, 1, 'the last verified board remains authoritative');
  assert.equal(observer.admitsAnalysis(), false);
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

test('one later matching observation cannot bypass the two-read recovery gate', async () => {
  const { observer } = scripted([
    [pick(1, '100')],
    [pick(1, '101')],
    [pick(1, '100')], // one matching read is still insufficient
    [pick(1, '100')],
    [pick(1, '100')],
  ]);
  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);

  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
  assert.equal(observer.admitsAnalysis(), false);

  const outcome = await observer.confirmReplacement();
  assert.equal(outcome.recovery, 'REAFFIRMED');
  assert.equal(observer.health, DRAFT_HEALTH.LIVE);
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

test('a cached Omega answer is visible only for its exact current semantic identity', async () => {
  const { observer } = scripted([[pick(1, '100')]]);
  const result = await observer.observe({ reconcile: false });
  const omega = { identity: result.identity, status: 'READY' };

  assert.equal(currentOmegaForIdentity(omega, result.identity), omega);
  assert.equal(currentOmegaForIdentity(omega, { ...result.identity, semanticHash: 'new-board' }), null);
  assert.equal(currentOmegaForIdentity(omega, null), null);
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

test('an incomplete observation cannot downgrade an existing integrity dispute', async () => {
  let observation = 0;
  const observer = createDraftObserver({
    fetchDraft: async () => { observation += 1; return DRAFT; },
    fetchPicks: async () => (observation === 1 ? [pick(1, '100')] : [pick(1, '101')]),
    fetchTradedPicks: async () => {
      if (observation >= 3) throw new Error('sleeper 503');
      return [];
    },
    fetchPlayers: async () => PLAYERS,
    sleeperUserId: 'user-me',
    workspace: { userId: 'user-me', leagueId: 'L1' },
  });
  observer.setDraftId('d1');

  await observer.observe({ reconcile: false });
  await assert.rejects(() => observer.observe(), DraftIntegrityConflictError);
  const incomplete = await observer.observe();

  assert.equal(incomplete.verified, false);
  assert.equal(observer.health, DRAFT_HEALTH.IN_DOUBT);
  assert.equal(observer.admitsAnalysis(), false);
});

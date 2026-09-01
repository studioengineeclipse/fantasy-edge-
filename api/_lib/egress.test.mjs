import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_EGRESS_POLICY,
  EGRESS_STATE,
  createEgressRunner,
  egressPolicyHash,
  minimizeDraftEnvelope,
  minimizeLeagueEnvelope,
  resolveEgressAuthority,
} from './egress.mjs';

const LEAGUE_PROJECTION = {
  edge: { label: 'OBSERVED_EDGE_SIGNALS', signals: [{ type: 'MATCHUP_LEAD', value: 5.2, unit: 'points', classification: 'OBSERVED_SCORE_DELTA' }], recommendation: null, rationale: 'r' },
  matchup: {
    label: 'OBSERVED_SCORE_STATE', myRosterId: 1, opponentRosterId: 2,
    myPoints: 101.4, opponentPoints: 96.2, scoreDifferential: 5.2, winProbability: null,
    matchups: [{ rosterId: 1, matchupId: 7, points: 101.4 }, { rosterId: 2, matchupId: 7, points: 96.2 }],
    rationale: 'r',
  },
  players: {
    label: 'OBSERVED_STATE', myRosterId: 1,
    rosters: [
      { rosterId: 1, playerIds: ['4034', '6794', '5045'], starterIds: ['4034'], playerCount: 3, starterCount: 1, record: { wins: 3, losses: 1, pointsFor: 412.5 } },
      { rosterId: 2, playerIds: ['1234'], starterIds: ['1234'], playerCount: 1, starterCount: 1, record: { wins: 2, losses: 2, pointsFor: 388.1 } },
    ],
    rationale: 'r',
  },
  waivers: {
    label: 'OBSERVED_FAAB_MARKET',
    recentTransactions: [{ transactionId: 'txn-secret-1', type: 'waiver', status: 'complete', waiverBid: 24 }],
    market: { sampleSize: 2, medianBid: 18, averageBid: 18, maxBid: 24, minBid: 12 },
    recommendation: null, rationale: 'r',
  },
  trades: { label: 'OBSERVED_TRADE_ACTIVITY', recentTrades: [{ transactionId: 'txn-secret-2', status: 'complete', createdAt: 1, adds: ['7777'], drops: ['1234'] }], recommendation: null, rationale: 'r' },
};

const DRAFT_STATE = {
  draftId: 'd1', leagueId: 'L1', season: '2026', status: 'drafting', phase: 'USER_ON_CLOCK',
  currentPickNo: 13, userOnClock: true, userPicksAway: 0, sequence: 12, myRosterId: 3,
  materiality: ['NEW_PICK'],
  picks: [{ pickNo: 12, playerId: '4034', playerName: 'A Back', position: 'RB', team: 'SF', rosterId: 5, pickedBy: 'user-9' }],
  candidates: [{ playerId: '6794', name: 'B Wide', position: 'WR', team: 'KC', searchRank: 12, needTier: 'REQUIRED', sourceSignal: 'Sleeper search_rank' }],
};

// ------------------------------------------------------------- authority

test('an API key alone is capability, never authority to transmit', () => {
  const authority = resolveEgressAuthority({ openaiApiKey: 'sk-test', egressEnabled: false, autonomousEgressEnabled: false });
  assert.equal(authority.state, EGRESS_STATE.CAPABILITY_PRESENT_EGRESS_DISABLED);
  assert.equal(authority.allowManual, false);
  assert.equal(authority.allowAutonomous, false);
});

test('no key at all reports no capability', () => {
  const authority = resolveEgressAuthority({ openaiApiKey: '', egressEnabled: true, autonomousEgressEnabled: true });
  assert.equal(authority.state, EGRESS_STATE.NO_MODEL_CAPABILITY);
  assert.equal(authority.allowManual, false);
  assert.equal(authority.allowAutonomous, false);
});

test('manual egress does not imply autonomous egress', () => {
  const authority = resolveEgressAuthority({ openaiApiKey: 'sk-test', egressEnabled: true, autonomousEgressEnabled: false });
  assert.equal(authority.state, EGRESS_STATE.MANUAL_EGRESS_ENABLED);
  assert.equal(authority.allowManual, true);
  assert.equal(authority.allowAutonomous, false);
});

test('autonomous egress requires both flags', () => {
  assert.equal(
    resolveEgressAuthority({ openaiApiKey: 'sk', egressEnabled: false, autonomousEgressEnabled: true }).allowAutonomous,
    false,
    'the autonomous flag alone cannot authorize transmission',
  );
  const both = resolveEgressAuthority({ openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: true });
  assert.equal(both.state, EGRESS_STATE.AUTONOMOUS_EGRESS_ENABLED);
  assert.equal(both.allowAutonomous, true);
});

test('resolved authority carries the model set and policy version used by autonomous analysis', () => {
  const authority = resolveEgressAuthority({
    openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: true,
  });

  assert.deepEqual(authority.models, ['gpt-5.6-terra', 'gpt-5.6-sol']);
  assert.equal(authority.policyVersion, 1);
});

test('a stale approved policy hash fails closed', () => {
  const authority = resolveEgressAuthority({
    openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: true,
    approvedPolicyHash: 'a-hash-from-an-older-envelope',
  });
  assert.equal(authority.state, EGRESS_STATE.AUTHORITY_STALE);
  assert.equal(authority.allowManual, false);
  assert.equal(authority.allowAutonomous, false);
});

test('a matching approved policy hash is accepted', () => {
  const authority = resolveEgressAuthority({
    openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: false,
    approvedPolicyHash: egressPolicyHash(),
  });
  assert.equal(authority.state, EGRESS_STATE.MANUAL_EGRESS_ENABLED);
  assert.equal(authority.allowManual, true);
});

test('the policy hash changes if the outbound envelope changes', () => {
  const base = egressPolicyHash();
  const widened = egressPolicyHash({ ...AI_EGRESS_POLICY, league: [...AI_EGRESS_POLICY.league, 'rosterPlayerIds'] });
  assert.notEqual(base, widened, 'widening the envelope must invalidate a prior approval');
});

// ------------------------------------------------------------ minimization

test('the league envelope omits roster and transaction identifiers entirely', () => {
  const envelope = minimizeLeagueEnvelope(LEAGUE_PROJECTION);
  const serialized = JSON.stringify(envelope);

  for (const leaked of ['4034', '6794', '5045', '1234', '7777', 'txn-secret-1', 'txn-secret-2']) {
    assert.ok(!serialized.includes(leaked), `identifier ${leaked} must not be transmitted`);
  }
  // The evidence that actually answers a league question survives.
  assert.equal(envelope.matchup.scoreDifferential, 5.2);
  assert.equal(envelope.waivers.market.medianBid, 18);
  assert.equal(envelope.players.myRosterPlayerCount, 3);
});

test('roster identifiers are pseudonymized where relational structure is needed', () => {
  const envelope = minimizeLeagueEnvelope(LEAGUE_PROJECTION);
  const serialized = JSON.stringify(envelope);
  // "which roster is mine vs the opponent" must survive without real ids.
  assert.ok(envelope.matchup.self);
  assert.ok(envelope.matchup.opponent);
  assert.notEqual(envelope.matchup.self, envelope.matchup.opponent);
  assert.ok(!serialized.includes('"myRosterId"'));
});

test('the draft envelope keeps candidate reasoning inputs but drops manager identity', () => {
  const { envelope, aliases } = minimizeDraftEnvelope(DRAFT_STATE);
  const serialized = JSON.stringify(envelope);

  assert.ok(!serialized.includes('user-9'), 'who made a pick is not needed to choose one');
  assert.ok(!serialized.includes('"rosterId":5'));

  // Candidates must keep enough to reason about; they are the question.
  assert.equal(envelope.candidates[0].name, 'B Wide');
  assert.equal(envelope.candidates[0].needTier, 'REQUIRED');
  assert.equal(envelope.userOnClock, true);

  // Player ids are aliased, and the map back is server-side only.
  assert.notEqual(envelope.candidates[0].ref, '6794');
  assert.equal(aliases.get(envelope.candidates[0].ref), '6794');
  assert.ok(!serialized.includes('6794'));
});

test('a returned alias resolves back to the real player id server-side', () => {
  const { envelope, aliases } = minimizeDraftEnvelope(DRAFT_STATE);
  const ref = envelope.candidates[0].ref;
  assert.equal(aliases.get(ref), '6794');
  assert.equal(aliases.get('not-an-alias'), undefined, 'an invented alias resolves to nothing');
});

// ---------------------------------------------------------------- runner

function runner(overrides = {}) {
  const calls = [];
  return {
    calls,
    run: createEgressRunner({
      authority: resolveEgressAuthority({ openaiApiKey: 'sk-test', egressEnabled: true, autonomousEgressEnabled: true }),
      fetchFn: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: 'ok' }) } }] }), { status: 200 });
      },
      ...overrides,
    }),
  };
}

test('the runner refuses to transmit when authority is absent', async () => {
  const { calls, run } = runner({
    authority: resolveEgressAuthority({ openaiApiKey: 'sk', egressEnabled: false, autonomousEgressEnabled: false }),
  });
  const result = await run({ origin: 'U', purpose: 'LEAGUE_QUESTION', envelope: { q: 1 }, analysisIdentity: 'x' });
  assert.equal(result.transmitted, false);
  assert.equal(result.reason, EGRESS_STATE.CAPABILITY_PRESENT_EGRESS_DISABLED);
  assert.deepEqual(calls, [], 'nothing may leave the server without authority');
});

test('an autonomous request is refused when only manual egress is authorized', async () => {
  const { calls, run } = runner({
    authority: resolveEgressAuthority({ openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: false }),
  });
  const manual = await run({ origin: 'U', purpose: 'DRAFT_QUESTION', envelope: { q: 1 }, analysisIdentity: 'x' });
  assert.equal(manual.transmitted, true);

  const autonomous = await run({ origin: 'M', purpose: 'DRAFT_MATERIAL_CHANGE', envelope: { q: 1 }, analysisIdentity: 'x' });
  assert.equal(autonomous.transmitted, false);
  assert.equal(calls.length, 1, 'only the user-triggered call was transmitted');
});

test('a transmitted call carries origin, purpose, identity and policy hash', async () => {
  const { run } = runner();
  const result = await run({ origin: 'M', purpose: 'DRAFT_MATERIAL_CHANGE', envelope: { q: 1 }, analysisIdentity: 'subject-1' });
  assert.equal(result.transmitted, true);
  assert.equal(result.receipt.origin, 'M');
  assert.equal(result.receipt.purpose, 'DRAFT_MATERIAL_CHANGE');
  assert.equal(result.receipt.analysisIdentity, 'subject-1');
  assert.equal(result.receipt.policyHash, egressPolicyHash());
});

test('the egress receipt reports field names and counts, never values', async () => {
  const { run } = runner();
  const result = await run({
    origin: 'U',
    purpose: 'LEAGUE_QUESTION',
    envelope: minimizeLeagueEnvelope(LEAGUE_PROJECTION),
    analysisIdentity: 'subject-1',
  });
  const serialized = JSON.stringify(result.receipt);
  assert.ok(Array.isArray(result.receipt.fields));
  assert.ok(result.receipt.fields.includes('matchup'));
  assert.equal(typeof result.receipt.fieldCount, 'number');
  // No observed value may appear in the receipt handed back to the client.
  assert.ok(!serialized.includes('5.2'));
  assert.ok(!serialized.includes('101.4'));
});

test('the runner never logs outbound values', async () => {
  const logged = [];
  const original = console.log;
  console.log = (...args) => logged.push(args.join(' '));
  try {
    const { run } = runner();
    await run({
      origin: 'U', purpose: 'LEAGUE_QUESTION',
      envelope: minimizeLeagueEnvelope(LEAGUE_PROJECTION),
      analysisIdentity: 'subject-1',
    });
  } finally {
    console.log = original;
  }
  const output = logged.join('\n');
  assert.ok(!output.includes('101.4'), 'Vercel logs are externally persisted state');
  assert.ok(!output.includes('sk-test'));
});

test('the Responses transport sets store:false when used', async () => {
  const { calls, run } = runner({ transport: 'responses' });
  await run({ origin: 'U', purpose: 'LEAGUE_QUESTION', envelope: { q: 1 }, analysisIdentity: 'x' });
  assert.equal(calls[0].body.store, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLayer2DraftFinding, DraftIntelligenceEngine } from '../server/fantasy/draft-intelligence.mjs';

const state = {
  draftId: 'd1', leagueId: 'l1', stateVersion: 8, sequence: 8, phase: 'USER_APPROACHING_CLOCK', userOnClock: false, userPicksAway: 2,
  picks: [{ pickNo: 8, playerId: 'gone', position: 'RB' }],
  candidates: [
    { playerId: 'p1', name: 'Alpha Runner', position: 'RB', team: 'BUF', searchRank: 5, needTier: 'REQUIRED', sourceSignal: 'Sleeper search_rank' },
    { playerId: 'p2', name: 'Beta Wide', position: 'WR', team: 'PHI', searchRank: 3, needTier: 'DEPTH', sourceSignal: 'Sleeper search_rank' },
    { playerId: 'p3', name: 'Gamma Tight', position: 'TE', team: 'SF', searchRank: 18, needTier: 'REQUIRED', sourceSignal: 'Sleeper search_rank' },
  ],
  materiality: ['USER_WITHIN_3_PICKS'],
};

function jsonResponse(payload) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });
}

test('Layer 2 produces a reproducible source-bound board index without pretending it is a projection or win probability', () => {
  const finding = buildLayer2DraftFinding(state);
  assert.equal(finding.classification, 'DETERMINISTIC_DRAFT_INDEX');
  assert.equal(finding.candidatePlayerId, 'p1');
  assert.equal(finding.metrics.projection, null);
  assert.equal(finding.metrics.winProbability, null);
  assert.match(finding.basis.join(' '), /Sleeper search_rank/);
});

test('2⊗3⊗1 reaches an actionable recommendation only when both AI layers agree and Layer 1 final run approves', async () => {
  const calls = [];
  const fetchFn = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    calls.push(body.model);
    if (calls.length === 1) return jsonResponse({ candidatePlayerId: 'p1', position: 'SUPPORT', reasons: ['roster fit'], reversalConditions: ['p1 drafted'], unresolved: [] });
    if (calls.length === 2) return jsonResponse({ candidatePlayerId: 'p1', position: 'SUPPORT', reasons: ['branch survives'], reversalConditions: ['source stale'], unresolved: [] });
    return jsonResponse({ outcome: 'APPROVE_CONSENSUS', dispute: null, reasons: ['all layers align'] });
  };
  const engine = new DraftIntelligenceEngine({ apiKey: 'test-key', fetchFn });
  const result = await engine.analyze({ state });
  assert.equal(result.status, 'CONSENSUS_APPROVED');
  assert.equal(result.recommendation.playerId, 'p1');
  assert.deepEqual(calls, ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-sol']);
});

test('disagreement produces a user decision packet and never fabricates consensus', async () => {
  let call = 0;
  const fetchFn = async () => {
    call += 1;
    return call === 1
      ? jsonResponse({ candidatePlayerId: 'p2', position: 'SUPPORT', reasons: ['context'], reversalConditions: [], unresolved: [] })
      : jsonResponse({ candidatePlayerId: 'p1', position: 'SUPPORT', reasons: ['math'], reversalConditions: [], unresolved: [] });
  };
  const engine = new DraftIntelligenceEngine({ apiKey: 'test-key', fetchFn });
  const result = await engine.analyze({ state });
  assert.equal(result.status, 'USER_DECISION_REQUIRED');
  assert.equal(result.recommendation, null);
  assert.equal(result.decisionPacket.options.length >= 2, true);
  assert.equal(call, 2);
});

test('without a configured OpenAI key, deterministic intelligence remains usable but is not mislabeled as 2⊗3⊗1 consensus', async () => {
  const engine = new DraftIntelligenceEngine({ apiKey: '' });
  const result = await engine.analyze({ state });
  assert.equal(result.status, 'DETERMINISTIC_ONLY');
  assert.equal(result.recommendation, null);
  assert.equal(result.layer2.candidatePlayerId, 'p1');
});

test('all live-draft model calls inherit the analysis abort signal so superseded state can cancel in-flight reasoning', async () => {
  const controller = new AbortController();
  const seenSignals = [];
  let call = 0;
  const fetchFn = async (_url, init) => {
    seenSignals.push(init.signal);
    call += 1;
    if (call === 1) return jsonResponse({ candidatePlayerId: 'p1', position: 'SUPPORT', reasons: [], reversalConditions: [], unresolved: [] });
    if (call === 2) return jsonResponse({ candidatePlayerId: 'p1', position: 'SUPPORT', reasons: [], reversalConditions: [], unresolved: [] });
    return jsonResponse({ outcome: 'APPROVE_CONSENSUS', dispute: null, reasons: [] });
  };
  const engine = new DraftIntelligenceEngine({ apiKey: 'test-key', fetchFn });
  await engine.analyze({ state, signal: controller.signal });
  assert.equal(seenSignals.length, 3);
  assert.equal(seenSignals.every((signal) => signal === controller.signal), true);
});

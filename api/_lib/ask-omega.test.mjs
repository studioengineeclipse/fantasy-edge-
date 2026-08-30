import test from 'node:test';
import assert from 'node:assert/strict';

import { askDraftOmega, askLeagueOmega, deterministicLeagueAnswer } from './ask-omega.mjs';
import { resolveEgressAuthority } from './egress.mjs';

const grantManual = () => resolveEgressAuthority({ openaiApiKey: 'sk-test-key', egressEnabled: true });
import { buildLeagueIntelligenceContext } from '@b1mu/engine/sleeper-normalize';
import { projectLeagueIntelligence } from '@b1mu/engine/league-intelligence-core';
import { identityMatches, semanticIdentity } from './draft-snapshot.mjs';
import { createDraftState } from '@b1mu/engine/live-draft-core';

const projection = () => projectLeagueIntelligence(buildLeagueIntelligenceContext({
  sleeperUserId: 'user-me',
  rosters: [{ roster_id: 1, owner_id: 'user-me', players: ['1', '2'], starters: ['1'], settings: { wins: 2, losses: 1, fpts: 300 } },
            { roster_id: 2, owner_id: 'rival', players: ['3'], starters: ['3'], settings: {} }],
  matchups: [{ roster_id: 1, matchup_id: 4, points: 100 }, { roster_id: 2, matchup_id: 4, points: 90 }],
  transactions: [{ transaction_id: 'a', type: 'waiver', status: 'complete', settings: { waiver_bid: 10 } },
                 { transaction_id: 'b', type: 'waiver', status: 'complete', settings: { waiver_bid: 30 } }],
}));

const draftState = (picks = []) => createDraftState({
  draft: {
    draft_id: 'd1', league_id: 'L1', season: '2026', type: 'snake', status: 'drafting',
    settings: { teams: 2, rounds: 2, slots_rb: 1, slots_wr: 1 },
    draft_order: { 'user-me': 1 }, slot_to_roster_id: { 1: 1, 2: 2 },
  },
  picks,
  playerMap: {
    100: { player_id: '100', full_name: 'A Back', position: 'RB', team: 'SF', search_rank: 1, status: 'active' },
    101: { player_id: '101', full_name: 'B Wide', position: 'WR', team: 'KC', search_rank: 2, status: 'active' },
  },
  sleeperUserId: 'user-me',
  previousState: null,
});

test('the league-wide fallback answers from observed evidence, not the draft board', () => {
  const result = deterministicLeagueAnswer(projection(), 'How is my waiver budget doing?');
  assert.match(result.answer, /FAAB baseline from 2 observed completed bids/);
  assert.match(result.answer, /median 20/);
  assert.equal(result.recommendation, null);
  assert.equal(result.classification, 'CONTEXTUAL_INFERENCE');
  // The forbidden substitution: no draft candidate leaks into a league answer.
  assert.doesNotMatch(result.answer, /A Back|B Wide|candidatePlayerId/);
  assert.ok(result.unresolved.some((u) => /not fabricated/.test(u)));
});

test('league Ask Omega is deterministic-only with no API key', async () => {
  const result = await askLeagueOmega({
    projection: projection(),
    question: 'Where do I stand?',
    authority: resolveEgressAuthority({ openaiApiKey: '' }),
  });
  assert.equal(result.status, 'DETERMINISTIC_ONLY');
  assert.equal(result.recommendation, null);
  assert.ok(result.unresolved.some((u) => /Model reasoning layers are unavailable/.test(u)));
});

test('league Ask Omega never sends the key anywhere but OpenAI, and uses the model answer when it works', async () => {
  let seenUrl = null;
  let seenAuth = null;
  const result = await askLeagueOmega({
    projection: projection(),
    question: 'Where do I stand?',
    authority: grantManual(),
    fetchFn: async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.Authorization;
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ answer: 'You lead by 10.', confidence: 'HIGH', unresolved: [] }) } }],
      }), { status: 200 });
    },
  });
  assert.equal(seenUrl, 'https://api.openai.com/v1/chat/completions');
  assert.equal(seenAuth, 'Bearer sk-test-key');
  assert.equal(result.status, 'MODEL_ANSWERED');
  assert.equal(result.answer, 'You lead by 10.');
  assert.equal(result.recommendation, null);
});

test('league Ask Omega skips Responses reasoning items and reads the assistant output text', async () => {
  const result = await askLeagueOmega({
    projection: projection(),
    question: 'Where do I stand?',
    authority: grantManual(),
    fetchFn: async () => new Response(JSON.stringify({
      output: [
        { id: 'rs_fixture', type: 'reasoning', summary: [] },
        {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          content: [{
            type: 'output_text',
            text: JSON.stringify({ answer: 'You lead by 10.', confidence: 'HIGH', unresolved: [] }),
            annotations: [],
          }],
        },
      ],
    }), { status: 200 }),
  });

  assert.equal(result.status, 'MODEL_ANSWERED');
  assert.equal(result.answer, 'You lead by 10.');
  assert.equal(result.recommendation, null);
});

test('a failing model call falls back to deterministic evidence rather than erroring out', async () => {
  for (const fetchFn of [
    async () => new Response('nope', { status: 500 }),
    async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    async () => { throw new TypeError('network down'); },
  ]) {
    const result = await askLeagueOmega({ projection: projection(), question: 'q', authority: grantManual(), fetchFn });
    assert.equal(result.status, 'AI_UNAVAILABLE');
    assert.match(result.answer, /Deterministic answer from observed Sleeper state/);
    assert.equal(result.recommendation, null);
  }
});

test('draft Ask Omega is deterministic-only without a key and carries its semantic identity', async () => {
  const state = draftState();
  const identity = semanticIdentity(state);
  const result = await askDraftOmega({
    state, identity, question: 'Who now?',
    authority: resolveEgressAuthority({ openaiApiKey: '' }),
  });

  assert.equal(result.status, 'DETERMINISTIC_ONLY');
  assert.equal(result.recommendation, null);
  assert.ok(result.deterministic.candidatePlayerId, 'deterministic board still produces a candidate');
  assert.deepEqual(result.identity, identity);
  assert.equal(identity.draftId, 'd1');
  assert.equal(typeof identity.semanticHash, 'string');
});

test('draft Ask Omega skips Responses reasoning items and resolves the returned candidate alias', async () => {
  const state = draftState();
  const identity = semanticIdentity(state);
  const result = await askDraftOmega({
    state,
    identity,
    question: 'Who now?',
    authority: grantManual(),
    fetchFn: async () => new Response(JSON.stringify({
      output: [
        { id: 'rs_fixture', type: 'reasoning', summary: [] },
        {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          content: [{
            type: 'output_text',
            text: JSON.stringify({
              candidateRef: 'p1',
              position: 'SUPPORT',
              reasons: ['Best verified candidate.'],
              reversalConditions: [],
              unresolved: [],
            }),
            annotations: [],
          }],
        },
      ],
    }), { status: 200 }),
  });

  assert.equal(result.status, 'MODEL_ANSWERED');
  assert.equal(result.recommendation?.playerId, state.candidates[0].playerId);
  assert.equal(result.layer3.position, 'SUPPORT');
});

test('draft Ask Omega reports INDETERMINATE when no draft exists, instead of guessing', async () => {
  const result = await askDraftOmega({ state: null, identity: null, question: 'Who now?', authority: grantManual() });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.recommendation, null);
});

test('draft Ask Omega refuses recommendations after the authoritative board completes', async () => {
  const state = { ...draftState(), draftCompleted: true, phase: 'DRAFT_COMPLETE', status: 'complete' };
  const identity = semanticIdentity(state);
  let transmitted = false;
  const result = await askDraftOmega({
    state,
    identity,
    question: 'Who now?',
    authority: grantManual(),
    fetchFn: async () => { transmitted = true; throw new Error('must not transmit'); },
  });

  assert.equal(result.status, 'INDETERMINATE');
  assert.deepEqual(result.identity, identity, 'the terminal board identity remains explicit');
  assert.equal(result.recommendation, null);
  assert.equal(result.deterministic, null);
  assert.equal(transmitted, false);
});

test('semantic identity is stable across observation history, unlike stateVersion', () => {
  const PLAYERS = {
    100: { player_id: '100', full_name: 'A Back', position: 'RB', team: 'SF', search_rank: 1, status: 'active' },
    101: { player_id: '101', full_name: 'B Wide', position: 'WR', team: 'KC', search_rank: 2, status: 'active' },
  };
  const settings = { teams: 2, rounds: 2, slots_rb: 1, slots_wr: 1 };
  const base = { draft_id: 'd1', league_id: 'L1', season: '2026', type: 'snake', settings, draft_order: { 'user-me': 1 }, slot_to_roster_id: { 1: 1, 2: 2 } };
  const pick1 = { draft_id: 'd1', pick_no: 1, round: 1, draft_slot: 1, roster_id: 1, player_id: '100', metadata: { position: 'RB' } };
  const observe = (draft, picks, previousState) =>
    createDraftState({ draft, picks, playerMap: PLAYERS, sleeperUserId: 'user-me', previousState });

  // A browser that sat through the whole lifecycle: armed pre-draft, saw the
  // draft go live, then saw pick 1 land. Each material transition advances
  // stateVersion, including the pre_draft -> drafting flip that added no picks.
  const armed = observe({ ...base, status: 'pre_draft' }, [], null);
  const live = observe({ ...base, status: 'drafting' }, [], armed);
  const incremental = observe({ ...base, status: 'drafting' }, [pick1], live);

  // A fresh server rebuild — or a phone that reloaded after pick 1 — sees the
  // identical Sleeper facts with no observation history at all.
  const rebuilt = observe({ ...base, status: 'drafting' }, [pick1], null);

  // stateVersion counts observations, so the two legitimately disagree.
  assert.equal(incremental.stateVersion, 2);
  assert.equal(rebuilt.stateVersion, 1);
  assert.notEqual(incremental.stateHash, rebuilt.stateHash);

  // semanticHash describes content, so it agrees. This is why identity is
  // built on it: fencing on stateVersion would discard a valid answer here.
  assert.equal(incremental.semanticHash, rebuilt.semanticHash);
  assert.ok(identityMatches(semanticIdentity(incremental), semanticIdentity(rebuilt)));
});

test('identityMatches rejects a stale or foreign draft observation', () => {
  const a = semanticIdentity(draftState());
  assert.equal(identityMatches(a, { ...a, sequence: a.sequence + 1 }), false);
  assert.equal(identityMatches(a, { ...a, semanticHash: 'x'.repeat(64) }), false);
  assert.equal(identityMatches(a, { ...a, draftId: 'other' }), false);
  assert.equal(identityMatches(a, { ...a, workspace: 'foreign:league' }), false);
  assert.equal(identityMatches(a, null), false);
  assert.equal(identityMatches(null, a), false);
});

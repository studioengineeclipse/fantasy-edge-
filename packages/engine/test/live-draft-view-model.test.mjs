import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDraftBoard, deriveOnClockDecision, deriveDraftStatusLabel } from '../client/src/lib/live-draft-view-model.mjs';

const state = {
  draftId: 'd1', status: 'drafting', phase: 'USER_ON_CLOCK', teams: 4, rounds: 2, currentPickNo: 3, currentRound: 1,
  onClockDraftSlot: 3, userOnClock: true, userPicksAway: 0,
  picks: [
    { pickNo: 1, round: 1, draftSlot: 1, playerId: 'p1', playerName: 'Alpha', position: 'RB', team: 'BUF', rosterId: 1 },
    { pickNo: 2, round: 1, draftSlot: 2, playerId: 'p2', playerName: 'Beta', position: 'WR', team: 'PHI', rosterId: 2 },
  ],
  candidates: [{ playerId: 'p3', name: 'Gamma', position: 'TE', team: 'SF', needTier: 'REQUIRED', searchRank: 8 }],
};

test('draft board marks existing picks and the current on-clock cell without inventing a pick', () => {
  const board = buildDraftBoard(state);
  assert.equal(board[0].cells[0].pick?.playerName, 'Alpha');
  assert.equal(board[0].cells[2].current, true);
  assert.equal(board[0].cells[2].pick, null);
});

test('on-clock decision distinguishes consensus recommendation from deterministic fallback', () => {
  const fallback = deriveOnClockDecision(state, null);
  assert.equal(fallback.label, 'TOP DETERMINISTIC BOARD');
  assert.equal(fallback.player.playerId, 'p3');
  assert.equal(fallback.consensus, false);
  const approved = deriveOnClockDecision(state, { status: 'CONSENSUS_APPROVED', recommendation: { playerId: 'p3', name: 'Gamma', position: 'TE', team: 'SF' } });
  assert.equal(approved.label, 'Ω PICK');
  assert.equal(approved.consensus, true);
});

test('a single model answer is shown as model review, not consensus or deterministic output', () => {
  const modelRecommendation = {
    playerId: 'p4', name: 'Delta', position: 'WR', team: 'DAL',
  };
  const reviewed = deriveOnClockDecision(state, {
    status: 'MODEL_ANSWERED',
    recommendation: modelRecommendation,
  });

  assert.equal(reviewed.label, 'MODEL REVIEW');
  assert.equal(reviewed.player.playerId, 'p4');
  assert.equal(reviewed.consensus, false);
  assert.match(reviewed.explanation, /one authorized model synthesis/i);
  assert.match(reviewed.explanation, /not 2⊗3⊗1 consensus/i);
});

test('draft status label elevates the permanent Draft tab only for armed/live states', () => {
  assert.equal(deriveDraftStatusLabel({ status: 'drafting' }), '● LIVE DRAFT Ω');
  assert.equal(deriveDraftStatusLabel({ status: 'pre_draft' }), '● LIVE DRAFT Ω');
  assert.equal(deriveDraftStatusLabel({ status: 'complete' }), 'Draft');
});

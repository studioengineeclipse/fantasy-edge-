import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectLiveFeed,
  selectPrimaryDraft,
  shouldRefreshDraftDiscovery,
  shouldRunDeepDraftAnalysis,
} from '../server/fantasy/live-draft-projection.mjs';

test('active drafting state outranks upcoming and completed drafts', () => {
  const drafts = [
    { draft_id: 'done', status: 'complete', start_time: 1 },
    { draft_id: 'soon', status: 'pre_draft', start_time: 300 },
    { draft_id: 'live', status: 'drafting', start_time: 200 },
  ];
  assert.equal(selectPrimaryDraft(drafts)?.draft_id, 'live');
});

test('when no draft is active, one upcoming draft wins before completed history', () => {
  const drafts = [
    { draft_id: 'done', status: 'complete', start_time: 200 },
    { draft_id: 'soon', status: 'pre_draft', start_time: 300 },
  ];
  assert.equal(selectPrimaryDraft(drafts)?.draft_id, 'soon');
});

test('competing upcoming drafts require explicit selection', () => {
  const drafts = [
    { draft_id: 'later', status: 'pre_draft', start_time: 500 },
    { draft_id: 'soon', status: 'pre_draft', start_time: 300 },
  ];
  assert.equal(selectPrimaryDraft(drafts), null);
});

test('completed-only history is never substituted as the current draft', () => {
  const drafts = [
    { draft_id: 'done-new', status: 'complete', start_time: 500 },
    { draft_id: 'done-old', status: 'complete', start_time: 200 },
  ];

  assert.equal(selectPrimaryDraft(drafts), null);
});

test('competing active drafts require explicit selection instead of silently choosing one', () => {
  const drafts = [
    { draft_id: 'live-newer', status: 'drafting', start_time: 500 },
    { draft_id: 'live-older', status: 'drafting', start_time: 200 },
  ];

  assert.equal(selectPrimaryDraft(drafts), null);
});

test('completed local state reopens discovery until authority moves off that draft', () => {
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: 'd1', draftCompleted: true, status: 'drafting' }), true);
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: 'd1', draftCompleted: false, status: 'complete' }), true);
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: 'd1', draftCompleted: false, phase: 'DRAFT_COMPLETE' }), true);
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: 'd1', draftCompleted: false }), false);
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: 'd2', draftCompleted: true }), false);
  assert.equal(shouldRefreshDraftDiscovery({ observedDraftId: 'd1', primaryDraftId: null, draftCompleted: true }), false);
});

test('every new pick triggers autonomous deep draft feedback while other material triggers remain supported', () => {
  assert.equal(shouldRunDeepDraftAnalysis(['NEW_PICK']), true);
  assert.equal(shouldRunDeepDraftAnalysis(['NEW_PICK', 'TOP_CANDIDATE_REMOVED']), true);
  assert.equal(shouldRunDeepDraftAnalysis(['USER_ON_CLOCK']), true);
});

test('live feed is factual, ordered newest-first, and does not label inference as Sleeper fact', () => {
  const state = { picks: [
    { pickNo: 1, playerName: 'Alpha', position: 'RB', team: 'BUF', rosterId: 1 },
    { pickNo: 2, playerName: 'Beta', position: 'WR', team: 'PHI', rosterId: 2 },
  ] };
  const feed = projectLiveFeed(state);
  assert.equal(feed[0].pickNo, 2);
  assert.equal(feed[0].classification, 'SLEEPER_OBSERVATION');
  assert.match(feed[0].text, /Beta/);
});

test('persisted Omega history projects only an analysis bound to the current draft state version', async () => {
  const { selectOmegaForState } = await import('../server/fantasy/live-draft-projection.mjs');
  const messages = [
    { stateVersion: 4, message: { status: 'OLD' } },
    { stateVersion: 6, message: { status: 'CURRENT' } },
    { stateVersion: 5, message: { status: 'STALE_LATE_WRITE' } },
  ];
  assert.deepEqual(selectOmegaForState(messages, 6), { status: 'CURRENT' });
  assert.equal(selectOmegaForState(messages, 7), null);
});

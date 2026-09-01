import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeDraftDiscovery,
  describeDraftProgress,
  describeSlotEvidence,
} from './draft-integrity-ui.mjs';

test('provisional slot evidence labels the slot and permits qualified clock claims', () => {
  const description = describeSlotEvidence({
    userDraftSlot: 10,
    slotEvidenceState: 'PROVISIONAL',
  });

  assert.match(description.label, /slot 10/i);
  assert.match(description.label, /provisional/i);
  assert.equal(description.severity, 'CAUTION');
  assert.equal(description.clockClaimsAllowed, true);
});

test('corroborated slot evidence is visibly verified', () => {
  const description = describeSlotEvidence({
    userDraftSlot: 10,
    slotEvidenceState: 'CORROBORATED',
  });

  assert.match(description.label, /slot 10/i);
  assert.match(description.label, /corroborated/i);
  assert.equal(description.severity, 'VERIFIED');
  assert.equal(description.clockClaimsAllowed, true);
});

test('conflicted slot evidence suppresses clock claims', () => {
  const description = describeSlotEvidence({
    userDraftSlot: null,
    slotEvidenceState: 'CONFLICTED',
  });

  assert.match(description.label, /conflict/i);
  assert.equal(description.severity, 'DANGER');
  assert.equal(description.clockClaimsAllowed, false);
});

test('mapping-only and unknown evidence stay visibly unresolved', () => {
  const mappingOnly = describeSlotEvidence({
    userDraftSlot: null,
    slotEvidenceState: 'MAPPING_OBSERVED',
  });
  const unknown = describeSlotEvidence({
    userDraftSlot: null,
    slotEvidenceState: 'UNKNOWN',
  });

  assert.match(mappingOnly.label, /mapping observed/i);
  assert.match(mappingOnly.label, /unresolved/i);
  assert.equal(mappingOnly.clockClaimsAllowed, false);
  assert.match(unknown.label, /unknown/i);
  assert.equal(unknown.clockClaimsAllowed, false);
});

test('a usable evidence label still requires a valid draft slot', () => {
  const description = describeSlotEvidence({
    userDraftSlot: null,
    slotEvidenceState: 'PROVISIONAL',
  });

  assert.match(description.label, /unknown/i);
  assert.equal(description.severity, 'CAUTION');
  assert.equal(description.clockClaimsAllowed, false);
});

test('completed progress never renders the post-draft sentinel as a current pick', () => {
  assert.deepEqual(
    describeDraftProgress({ draftCompleted: true, currentRound: 4, currentPickNo: 17 }),
    { complete: true, label: 'Draft complete', clockLabel: 'Draft complete' },
  );
  assert.deepEqual(
    describeDraftProgress({ draftCompleted: false, currentRound: 3, currentPickNo: 9 }),
    { complete: false, label: 'Round 3 · Pick 9', clockLabel: null },
  );
  assert.deepEqual(
    describeDraftProgress({ status: 'complete', currentRound: 3, currentPickNo: 7 }),
    { complete: true, label: 'Draft complete', clockLabel: 'Draft complete' },
  );
  assert.deepEqual(
    describeDraftProgress({ phase: 'DRAFT_COMPLETE', currentRound: 3, currentPickNo: 7 }),
    { complete: true, label: 'Draft complete', clockLabel: 'Draft complete' },
  );
});

test('draft discovery failure is visibly degraded and distinct from observed no-current-draft', () => {
  const failed = describeDraftDiscovery({
    isError: true,
    isLoading: false,
    hasData: false,
    errorMessage: 'Sleeper 503',
  });
  const loading = describeDraftDiscovery({ isLoading: true, hasData: false });
  const observedNone = describeDraftDiscovery({ isError: false, isLoading: false, hasData: true });

  assert.equal(failed.status, 'DEGRADED');
  assert.match(failed.message, /discovery unavailable/i);
  assert.match(failed.message, /retry/i);
  assert.equal(loading.status, 'RECOVERING');
  assert.equal(observedNone, null, 'only a successful observation may fall through to no-current-draft copy');
});

test('multiple equally authoritative drafts surface IN_DOUBT instead of looking like no draft', () => {
  const conflict = describeDraftDiscovery({
    isError: false,
    isLoading: false,
    hasData: true,
    selectionStatus: 'CONFLICT',
  });

  assert.equal(conflict.status, 'IN_DOUBT');
  assert.match(conflict.message, /multiple current drafts/i);
  assert.match(conflict.message, /selection/i);
});

test('browser analysis policy exactly mirrors the public backend authority envelope', async () => {
  const module = await import('./draft-integrity-ui.mjs');
  const enabled = module.resolveDraftAnalysisPolicy?.({
    modelEnabled: true,
    models: ['gpt-5.6-terra', 'gpt-5.6-sol'],
    egressPolicyVersion: 3,
  });
  const disabled = module.resolveDraftAnalysisPolicy?.({
    modelEnabled: false,
    models: ['must-not-run'],
    egressPolicyVersion: 3,
  });

  assert.deepEqual(enabled, {
    modelEnabled: true,
    models: ['gpt-5.6-terra', 'gpt-5.6-sol'],
    egressPolicyVersion: 3,
  });
  assert.deepEqual(disabled, {
    modelEnabled: false,
    models: [],
    egressPolicyVersion: 3,
  });
});

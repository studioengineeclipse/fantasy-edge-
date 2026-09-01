function validDraftSlot(value) {
  const slot = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(slot) && slot > 0 ? slot : null;
}

export function resolveDraftAnalysisPolicy(policy = null) {
  const modelEnabled = policy?.modelEnabled === true;
  return {
    modelEnabled,
    models: modelEnabled && Array.isArray(policy?.models)
      ? policy.models.filter((model) => typeof model === 'string' && model.trim()).map((model) => model.trim())
      : [],
    egressPolicyVersion: Number.isInteger(policy?.egressPolicyVersion) && policy.egressPolicyVersion > 0
      ? policy.egressPolicyVersion
      : 1,
  };
}

export function describeDraftDiscovery({
  isError = false, isLoading = false, hasData = false, errorMessage = null,
  selectionStatus = null,
} = {}) {
  if (isError) {
    const detail = typeof errorMessage === 'string' && errorMessage.trim()
      ? ` (${errorMessage.trim().slice(0, 160)})`
      : '';
    return {
      status: 'DEGRADED',
      message: `Draft discovery unavailable${detail}. Retrying; this is not evidence that no current draft exists.`,
    };
  }
  if (isLoading && !hasData) {
    return { status: 'RECOVERING', message: 'Discovering the current Sleeper draft.' };
  }
  if (selectionStatus === 'CONFLICT') {
    return {
      status: 'IN_DOUBT',
      message: 'Sleeper reported multiple current drafts with equal authority. Draft selection must be resolved before live observation begins.',
    };
  }
  return null;
}

export function describeDraftProgress({
  draftCompleted = false, status = null, phase = null, currentRound = null, currentPickNo = null,
} = {}) {
  if (draftCompleted || status === 'complete' || phase === 'DRAFT_COMPLETE') {
    return { complete: true, label: 'Draft complete', clockLabel: 'Draft complete' };
  }
  return {
    complete: false,
    label: `Round ${currentRound ?? '?'} · Pick ${currentPickNo ?? '?'}`,
    clockLabel: null,
  };
}

/**
 * Convert engine evidence into compact operator-facing language. Clock claims
 * are admissible only when at least one concrete source resolves a usable
 * slot; an evidence label by itself never grants that authority.
 */
export function describeSlotEvidence({ userDraftSlot = null, slotEvidenceState = 'UNKNOWN' } = {}) {
  const slot = validDraftSlot(userDraftSlot);

  if (slotEvidenceState === 'CORROBORATED' && slot != null) {
    return {
      label: `Slot ${slot} · corroborated`,
      severity: 'VERIFIED',
      clockClaimsAllowed: true,
    };
  }

  if (slotEvidenceState === 'PROVISIONAL' && slot != null) {
    return {
      label: `Slot ${slot} · provisional`,
      severity: 'CAUTION',
      clockClaimsAllowed: true,
    };
  }

  if (slotEvidenceState === 'CONFLICTED') {
    return {
      label: 'Draft slot conflict',
      severity: 'DANGER',
      clockClaimsAllowed: false,
    };
  }

  if (slotEvidenceState === 'MAPPING_OBSERVED') {
    return {
      label: 'Slot mapping observed · user unresolved',
      severity: 'CAUTION',
      clockClaimsAllowed: false,
    };
  }

  return {
    label: 'Draft slot unknown',
    severity: 'CAUTION',
    clockClaimsAllowed: false,
  };
}

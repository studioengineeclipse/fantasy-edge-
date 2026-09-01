const DEEP_TRIGGERS = new Set([
  'NEW_PICK',
  'TOP_CANDIDATE_REMOVED',
  'USER_ON_CLOCK',
  'USER_WITHIN_3_PICKS',
  'POSITION_RUN',
  'CANDIDATE_ORDER_CHANGED',
  'TIER_BREAK_CROSSED',
  'ROSTER_NEED_STATE_CHANGED',
  'EVIDENCE_STATUS_CHANGED',
  'CONFLICT_REQUIRES_REOPEN',
]);

export const DRAFT_SELECTION = Object.freeze({
  SELECTED: 'SELECTED',
  NONE: 'NONE',
  CONFLICT: 'CONFLICT',
});

export function resolvePrimaryDraftSelection(drafts = []) {
  const valid = drafts.filter((draft) => draft && draft.draft_id);
  const active = valid.filter((draft) => draft.status === 'drafting').sort((a, b) => Number(b.start_time ?? 0) - Number(a.start_time ?? 0));
  if (active.length === 1) return { status: DRAFT_SELECTION.SELECTED, draft: active[0], candidates: active };
  if (active.length > 1) return { status: DRAFT_SELECTION.CONFLICT, draft: null, candidates: active };
  const upcoming = valid.filter((draft) => draft.status === 'pre_draft').sort((a, b) => Number(a.start_time ?? Number.MAX_SAFE_INTEGER) - Number(b.start_time ?? Number.MAX_SAFE_INTEGER));
  if (upcoming.length === 1) return { status: DRAFT_SELECTION.SELECTED, draft: upcoming[0], candidates: upcoming };
  if (upcoming.length > 1) return { status: DRAFT_SELECTION.CONFLICT, draft: null, candidates: upcoming };
  return { status: DRAFT_SELECTION.NONE, draft: null, candidates: [] };
}

export function selectPrimaryDraft(drafts = []) {
  return resolvePrimaryDraftSelection(drafts).draft;
}

export function shouldRefreshDraftDiscovery({
  observedDraftId, primaryDraftId, draftCompleted, status = null, phase = null,
}) {
  const terminal = Boolean(draftCompleted || status === 'complete' || phase === 'DRAFT_COMPLETE');
  return Boolean(terminal && observedDraftId && observedDraftId === primaryDraftId);
}

export function shouldRunDeepDraftAnalysis(materiality = []) {
  return materiality.some((trigger) => DEEP_TRIGGERS.has(trigger));
}

export function projectLiveFeed(state) {
  const picks = Array.isArray(state?.picks) ? state.picks : [];
  return [...picks].reverse().slice(0, 40).map((pick) => ({
    id: `pick-${pick.pickNo}-${pick.playerId}`,
    pickNo: pick.pickNo,
    classification: 'SLEEPER_OBSERVATION',
    text: `Pick ${pick.pickNo}: ${pick.playerName}${pick.position ? ` · ${pick.position}` : ''}${pick.team ? ` ${pick.team}` : ''}`,
    rosterId: pick.rosterId ?? null,
    playerId: pick.playerId,
  }));
}

export function selectOmegaForState(messages = [], stateVersion) {
  if (stateVersion == null) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index];
    if (Number(entry?.stateVersion) === Number(stateVersion)) return entry?.message ?? null;
  }
  return null;
}

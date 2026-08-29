function slotForPick(pickNo, teams, type = 'snake') {
  const round = Math.floor((pickNo - 1) / teams) + 1;
  const within = ((pickNo - 1) % teams) + 1;
  return type === 'snake' && round % 2 === 0 ? teams - within + 1 : within;
}

export function buildDraftBoard(state) {
  if (!state) return [];
  const teams = Math.max(1, Number(state.teams) || 1);
  const rounds = Math.max(1, Number(state.rounds) || 1);
  const byPick = new Map((state.picks ?? []).map((pick) => [Number(pick.pickNo), pick]));
  const rows = [];
  for (let round = 1; round <= rounds; round += 1) {
    const cells = [];
    for (let within = 1; within <= teams; within += 1) {
      const pickNo = (round - 1) * teams + within;
      const draftSlot = slotForPick(pickNo, teams, state.type);
      const pick = byPick.get(pickNo) ?? null;
      cells.push({ pickNo, round, draftSlot, pick, current: !pick && Number(state.currentPickNo) === pickNo });
    }
    rows.push({ round, cells });
  }
  return rows;
}

export function deriveOnClockDecision(state, omega) {
  const approved = omega?.status === 'CONSENSUS_APPROVED' && omega?.recommendation;
  if (approved) return { label: 'Ω PICK', player: omega.recommendation, consensus: true, status: omega.status };
  return { label: 'TOP DETERMINISTIC BOARD', player: state?.candidates?.[0] ?? null, consensus: false, status: omega?.status ?? 'DETERMINISTIC_ONLY' };
}

export function deriveDraftStatusLabel(draft) {
  return draft?.status === 'drafting' || draft?.status === 'pre_draft' ? '● LIVE DRAFT Ω' : 'Draft';
}

const API_URL = 'https://api.openai.com/v1/chat/completions';
const VALID_POSITIONS = new Set(['SUPPORT', 'OPPOSE', 'CONDITIONAL', 'INDETERMINATE']);

function rankIndex(candidate, index) {
  const need = candidate.needTier === 'REQUIRED' ? 10_000 : 0;
  const sourceRank = Number.isFinite(Number(candidate.searchRank)) ? Math.max(0, 2_000 - Number(candidate.searchRank) * 10) : 0;
  const boardOrder = Math.max(0, 1_000 - index * 10);
  return need + sourceRank + boardOrder;
}

export function buildLayer2DraftFinding(state) {
  const candidates = Array.isArray(state?.candidates) ? state.candidates.slice(0, 20) : [];
  const scored = candidates.map((candidate, index) => ({ ...candidate, decisionIndex: rankIndex(candidate, index) }))
    .sort((a, b) => b.decisionIndex - a.decisionIndex || a.name.localeCompare(b.name));
  const top = scored[0] ?? null;
  const sourceSignals = [...new Set(scored.slice(0, 5).map((candidate) => candidate.sourceSignal).filter(Boolean))];
  return {
    layer: 2,
    classification: 'DETERMINISTIC_DRAFT_INDEX',
    stateVersion: Number(state?.stateVersion ?? 0),
    candidatePlayerId: top?.playerId ?? null,
    position: top ? 'SUPPORT' : 'INDETERMINATE',
    candidates: scored.slice(0, 12),
    metrics: {
      projection: null,
      winProbability: null,
      decisionIndex: top?.decisionIndex ?? null,
      userPicksAway: state?.userPicksAway ?? null,
      userOnClock: Boolean(state?.userOnClock),
    },
    basis: [
      ...sourceSignals,
      'Current authoritative Sleeper draft availability',
      'Roster required-position coverage',
      'Deterministic board order; not a fantasy-point projection or win probability',
    ],
    uncertainty: sourceSignals.length ? 'PROVIDER_LIMITED' : 'INDETERMINATE',
  };
}

function normalizeFinding(raw, allowedIds, layer) {
  if (!raw || typeof raw !== 'object') return { layer, candidatePlayerId: null, position: 'INDETERMINATE', reasons: [], reversalConditions: [], unresolved: ['invalid model output'] };
  const id = typeof raw.candidatePlayerId === 'string' && allowedIds.has(raw.candidatePlayerId) ? raw.candidatePlayerId : null;
  const position = VALID_POSITIONS.has(String(raw.position)) ? String(raw.position) : 'INDETERMINATE';
  const strings = (value) => Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 8) : [];
  return { layer, candidatePlayerId: id, position, reasons: strings(raw.reasons), reversalConditions: strings(raw.reversalConditions), unresolved: strings(raw.unresolved) };
}

function parseChatContent(body) {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('OpenAI draft reasoning returned no structured content');
  return JSON.parse(content);
}

function compactState(state, layer2) {
  return {
    draftId: state.draftId,
    leagueId: state.leagueId,
    stateVersion: state.stateVersion,
    phase: state.phase,
    currentPickNo: state.currentPickNo,
    userOnClock: state.userOnClock,
    userPicksAway: state.userPicksAway,
    materiality: state.materiality,
    recentPicks: (state.picks ?? []).slice(-12),
    candidates: layer2.candidates.slice(0, 10).map(({ decisionIndex, ...candidate }) => ({ ...candidate, deterministicDecisionIndex: decisionIndex })),
    deterministicFinding: {
      candidatePlayerId: layer2.candidatePlayerId,
      metrics: layer2.metrics,
      basis: layer2.basis,
      uncertainty: layer2.uncertainty,
    },
    constraints: [
      'Do not invent injuries, projections, ADP, value, odds, news, or private manager psychology.',
      'Do not alter deterministic numbers.',
      'Choose only a candidatePlayerId included in candidates, or null.',
      'Sleeper remains the external action surface; do not claim a pick was submitted.',
    ],
  };
}

export class DraftIntelligenceEngine {
  constructor({ apiKey = '', fetchFn = globalThis.fetch, layer3Model = 'gpt-5.6-terra', layer1Model = 'gpt-5.6-sol' } = {}) {
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
    this.layer3Model = layer3Model;
    this.layer1Model = layer1Model;
  }

  async #callModel(model, system, payload, signal = undefined) {
    const response = await this.fetchFn(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      signal,
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }],
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) throw new Error(`OpenAI draft reasoning failed with HTTP ${response.status}`);
    return parseChatContent(await response.json());
  }

  async analyze({ state, question = null, signal = undefined } = {}) {
    const layer2 = buildLayer2DraftFinding(state);
    if (!layer2.candidatePlayerId) {
      return { status: 'INDETERMINATE', recommendation: null, layer2, layer3: null, layer1: null, finalRun: null, decisionPacket: { options: [], unresolved: ['No validated available-player candidates'] } };
    }
    if (!this.apiKey) {
      return { status: 'DETERMINISTIC_ONLY', recommendation: null, layer2, layer3: null, layer1: null, finalRun: null, decisionPacket: null };
    }

    const allowedIds = new Set(layer2.candidates.map((candidate) => candidate.playerId));
    const context = compactState(state, layer2);
    if (question) context.question = String(question).slice(0, 2000);

    const layer3System = 'You are Layer 3 of B1μ Fantasy Edge Ω live-draft intelligence. Synthesize only the supplied verified draft state and deterministic findings. Return JSON: candidatePlayerId|null, position SUPPORT|OPPOSE|CONDITIONAL|INDETERMINATE, reasons string[], reversalConditions string[], unresolved string[]. Never invent external facts or modify deterministic values.';
    const layer1System = 'You are Layer 1 initial adversarial reasoning for B1μ Fantasy Edge Ω. Independently challenge assumptions using only the supplied state. Return JSON: candidatePlayerId|null, position SUPPORT|OPPOSE|CONDITIONAL|INDETERMINATE, reasons string[], reversalConditions string[], unresolved string[]. Never invent player projections or overwrite deterministic math.';

    let layer3;
    let layer1;
    try {
      const [raw3, raw1] = await Promise.all([
        this.#callModel(this.layer3Model, layer3System, context, signal),
        this.#callModel(this.layer1Model, layer1System, context, signal),
      ]);
      layer3 = normalizeFinding(raw3, allowedIds, 3);
      layer1 = normalizeFinding(raw1, allowedIds, 1);
    } catch (error) {
      return {
        status: 'AI_UNAVAILABLE', recommendation: null, layer2, layer3: null, layer1: null, finalRun: null,
        decisionPacket: { options: layer2.candidates.slice(0, 3), unresolved: [error instanceof Error ? error.message : 'AI reasoning unavailable'] },
      };
    }

    const candidate = layer2.candidatePlayerId;
    const consensus = layer3.candidatePlayerId === candidate && layer1.candidatePlayerId === candidate && layer3.position === 'SUPPORT' && layer1.position === 'SUPPORT';
    if (!consensus) {
      const optionIds = [...new Set([candidate, layer3.candidatePlayerId, layer1.candidatePlayerId].filter(Boolean))];
      return {
        status: 'USER_DECISION_REQUIRED', recommendation: null, layer2, layer3, layer1, finalRun: null,
        decisionPacket: {
          options: optionIds.map((id) => layer2.candidates.find((candidateItem) => candidateItem.playerId === id)).filter(Boolean),
          unresolved: [...new Set([...layer3.unresolved, ...layer1.unresolved, '2⊗3⊗1 did not reach action-authoritative agreement'])],
        },
      };
    }

    const finalSystem = 'You are Layer 1 FINAL RUN. You may only APPROVE_CONSENSUS or REOPEN_WITH_EXACT_DISPUTE. You cannot introduce a new candidate, alter deterministic values, invent evidence, or silently override prior findings. Return JSON: outcome, dispute|null, reasons string[].';
    let finalRun;
    try {
      const raw = await this.#callModel(this.layer1Model, finalSystem, { context, layer2, layer3, layer1, proposedCandidatePlayerId: candidate }, signal);
      const outcome = raw?.outcome === 'APPROVE_CONSENSUS' ? 'APPROVE_CONSENSUS' : 'REOPEN_WITH_EXACT_DISPUTE';
      finalRun = {
        outcome,
        dispute: typeof raw?.dispute === 'string' ? raw.dispute : null,
        reasons: Array.isArray(raw?.reasons) ? raw.reasons.filter((item) => typeof item === 'string').slice(0, 8) : [],
      };
    } catch (error) {
      return { status: 'FINAL_RUN_UNAVAILABLE', recommendation: null, layer2, layer3, layer1, finalRun: null, decisionPacket: { options: layer2.candidates.slice(0, 3), unresolved: [error instanceof Error ? error.message : 'Layer 1 final run unavailable'] } };
    }

    if (finalRun.outcome !== 'APPROVE_CONSENSUS') {
      return { status: 'REOPEN_REQUIRED', recommendation: null, layer2, layer3, layer1, finalRun, decisionPacket: { options: layer2.candidates.slice(0, 3), unresolved: [finalRun.dispute ?? 'Layer 1 reopened consensus'] } };
    }

    const selected = layer2.candidates.find((candidateItem) => candidateItem.playerId === candidate);
    return {
      status: 'CONSENSUS_APPROVED',
      recommendation: selected ? { playerId: selected.playerId, name: selected.name, position: selected.position, team: selected.team, decisionIndex: selected.decisionIndex } : null,
      layer2,
      layer3,
      layer1,
      finalRun,
      decisionPacket: null,
    };
  }
}

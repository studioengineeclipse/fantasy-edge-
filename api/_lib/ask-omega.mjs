// Ask Ω — league-wide and draft-scoped, each with its own deterministic floor.
//
// The two questions are not interchangeable. The draft Layer-2 finding answers
// "who should I take on the clock"; it is not an answer to "how does my waiver
// budget compare to the league". Using the draft finding as the league-wide
// fallback would answer a question with evidence about something else, which is
// exactly the substitution this project's doctrine forbids. So each path has
// its own fallback built from its own observed evidence.

import { buildLayer2DraftFinding } from '@b1mu/engine/draft-intelligence';
import { createEgressRunner, minimizeDraftEnvelope, minimizeLeagueEnvelope } from './egress.mjs';

function askResult({ answer, confidence, unresolved, stateTimestamp = null }) {
  return {
    answer,
    confidence,
    unresolved,
    classification: 'CONTEXTUAL_INFERENCE',
    // Structurally null: this surface reports evidence, it does not issue
    // action recommendations without validated projection/value inputs.
    recommendation: null,
    stateTimestamp,
  };
}

/**
 * Read model text without assuming that the first Responses output item is a
 * message. Reasoning and tool items may precede the assistant message; the raw
 * HTTP response has no SDK `output_text` helper, so direct-fetch callers must
 * locate `output_text` content explicitly.
 */
function modelResponseText(body) {
  const chatContent = body?.choices?.[0]?.message?.content;
  if (typeof chatContent === 'string' && chatContent.trim()) return chatContent;

  if (typeof body?.output_text === 'string' && body.output_text.trim()) {
    return body.output_text;
  }

  for (const item of Array.isArray(body?.output) ? body.output : []) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    const content = item.content
      .filter((part) => part?.type === 'output_text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    if (content.trim()) return content;
  }
  return null;
}

/**
 * Deterministic league-wide answer, built only from observed Sleeper state.
 * Used whenever no model key is configured, and as the floor when a model call
 * fails. It never invents a projection, a value, or a forecast.
 */
export function deterministicLeagueAnswer(projection, question) {
  const observed = [];
  const unresolved = [];

  const { matchup, waivers, trades, players, edge } = projection;

  if (matchup?.scoreDifferential != null) {
    observed.push(
      `Observed score differential is ${matchup.scoreDifferential > 0 ? '+' : ''}${matchup.scoreDifferential} `
      + `(${matchup.myPoints} vs ${matchup.opponentPoints}). This is live score state, not a win-probability forecast.`,
    );
  } else {
    unresolved.push('No observed head-to-head score state for the active week');
  }

  if (waivers?.market) {
    observed.push(
      `League FAAB baseline from ${waivers.market.sampleSize} observed completed bids: `
      + `median ${waivers.market.medianBid}, range ${waivers.market.minBid}–${waivers.market.maxBid}. `
      + 'This is a league-market reference, not a bid recommendation for a specific player.',
    );
  } else {
    unresolved.push('No completed waiver bids observed, so no FAAB baseline exists');
  }

  if (trades?.recentTrades?.length) {
    observed.push(`${trades.recentTrades.length} recent observed trade transaction(s) available for league-activity context.`);
  }

  const myRoster = players?.rosters?.find((roster) => roster.rosterId === players.myRosterId);
  if (myRoster) {
    observed.push(`Your roster holds ${myRoster.playerCount} players with ${myRoster.starterCount} starters set.`);
  } else {
    unresolved.push('Your roster could not be resolved from the observed league state');
  }

  for (const signal of edge?.signals ?? []) {
    observed.push(`Signal ${signal.type}: ${signal.value} ${signal.unit} (${signal.classification}).`);
  }

  unresolved.push('Player-level valuation, projections and ADP are not available and are not fabricated');
  unresolved.push('Model reasoning layers are unavailable; this is deterministic observed state only');

  const answer = observed.length
    ? `Deterministic answer from observed Sleeper state for: "${question}"\n\n`
      + observed.map((line) => `• ${line}`).join('\n')
    : `No validated observed league evidence is available yet for: "${question}". `
      + 'Nothing is inferred in place of it.';

  return askResult({
    answer,
    confidence: observed.length ? 'DETERMINISTIC_OBSERVED' : 'INDETERMINATE',
    unresolved,
  });
}

/**
 * League-wide Ask Ω.
 *
 * Transport is delegated to the EgressRunner, which enforces authority before
 * anything leaves the server, and the payload is the MINIMIZED envelope — not
 * the whole projection. This function previously posted every roster's
 * playerIds, owner ids, transaction ids and FAAB bids to OpenAI on the strength
 * of a key being present.
 */
export async function askLeagueOmega({
  projection, question, authority = null, fetchFn = fetch, observedAt = null, origin = 'U',
}) {
  const deterministic = deterministicLeagueAnswer(projection, question);

  // No authority means no transmission — and the deterministic floor is the
  // answer, not an error.
  if (!authority?.allowManual && !(origin === 'M' && authority?.allowAutonomous)) {
    return {
      ...deterministic,
      stateTimestamp: observedAt,
      status: 'DETERMINISTIC_ONLY',
      egress: { transmitted: false, reason: authority?.state ?? 'NO_MODEL_CAPABILITY' },
    };
  }

  const run = createEgressRunner({
    authority,
    fetchFn,
    system: 'You are Ask Ω for B1μ Fantasy Edge. Answer ONLY from the supplied observed league '
      + 'evidence. Never invent injuries, projections, ADP, value, odds or news. Never issue a '
      + 'forced recommendation. Return JSON: { "answer": string, "confidence": string, '
      + '"unresolved": string[] }.',
  });

  try {
    const outcome = await run({
      origin,
      purpose: 'LEAGUE_QUESTION',
      envelope: minimizeLeagueEnvelope(projection, question),
      analysisIdentity: observedAt,
    });

    if (!outcome.transmitted || !outcome.body) {
      return {
        ...deterministic,
        stateTimestamp: observedAt,
        status: outcome.transmitted ? 'AI_UNAVAILABLE' : 'DETERMINISTIC_ONLY',
        egress: { transmitted: outcome.transmitted, reason: outcome.reason, receipt: outcome.receipt },
      };
    }

    const content = modelResponseText(outcome.body);
    if (typeof content !== 'string' || !content.trim()) throw new Error('model returned no structured content');
    const parsed = JSON.parse(content);
    if (typeof parsed?.answer !== 'string' || !parsed.answer.trim()) throw new Error('model returned no answer');

    return {
      ...askResult({
        answer: parsed.answer,
        confidence: typeof parsed.confidence === 'string' ? parsed.confidence : 'MODEL_INFERENCE',
        unresolved: Array.isArray(parsed.unresolved)
          ? parsed.unresolved.filter((entry) => typeof entry === 'string').slice(0, 8)
          : [],
        stateTimestamp: observedAt,
      }),
      status: 'MODEL_ANSWERED',
      // A sanitized shape-only receipt, returned to the authenticated client
      // rather than written to externally persisted platform logs.
      egress: { transmitted: true, receipt: outcome.receipt },
    };
  } catch (error) {
    return {
      ...deterministic,
      stateTimestamp: observedAt,
      status: 'AI_UNAVAILABLE',
      unresolved: [
        ...deterministic.unresolved,
        error instanceof Error ? error.message : 'Model reasoning unavailable',
      ],
    };
  }
}

/**
 * Draft-scoped Ask Ω over server-rebuilt authoritative state. The returned
 * identity lets the browser discard an answer whose draft has moved on.
 */
export async function askDraftOmega({
  state, identity, evidence = null, question, authority = null, fetchFn = fetch, origin = 'U',
}) {
  if (!state) {
    return {
      status: 'INDETERMINATE',
      identity: null,
      recommendation: null,
      layer2: null,
      unresolved: ['No verified draft board is available for this workspace'],
    };
  }

  if (state.draftCompleted || state.phase === 'DRAFT_COMPLETE' || state.status === 'complete') {
    return {
      status: 'INDETERMINATE',
      identity,
      evidence,
      deterministic: null,
      recommendation: null,
      layer2: null,
      unresolved: ['The authoritative draft board is complete; no further pick recommendation is admissible'],
      egress: { transmitted: false, reason: 'DRAFT_COMPLETE' },
    };
  }

  // The deterministic finding is always computed, with or without a model.
  const layer2 = buildLayer2DraftFinding(state);
  const base = { identity, evidence, deterministic: layer2, recommendation: null };

  const permitted = origin === 'M' ? authority?.allowAutonomous : authority?.allowManual;
  if (!permitted) {
    return {
      ...base,
      status: 'DETERMINISTIC_ONLY',
      layer2,
      egress: { transmitted: false, reason: authority?.state ?? 'NO_MODEL_CAPABILITY' },
    };
  }

  const { envelope, aliases } = minimizeDraftEnvelope(state, question);
  const run = createEgressRunner({
    authority,
    fetchFn,
    system: 'You are Layer 3 of B1μ Fantasy Edge Ω live-draft intelligence. Synthesize only the '
      + 'supplied verified draft state. Return JSON: { "candidateRef": string|null, "position": '
      + '"SUPPORT"|"OPPOSE"|"CONDITIONAL"|"INDETERMINATE", "reasons": string[], '
      + '"reversalConditions": string[], "unresolved": string[] }. Never invent external facts.',
  });

  try {
    const outcome = await run({
      origin,
      purpose: origin === 'M' ? 'DRAFT_MATERIAL_CHANGE' : 'DRAFT_QUESTION',
      envelope,
      analysisIdentity: identity?.semanticHash ?? null,
    });

    if (!outcome.transmitted || !outcome.body) {
      return { ...base, status: 'AI_UNAVAILABLE', layer2, egress: { transmitted: outcome.transmitted, reason: outcome.reason } };
    }

    const content = modelResponseText(outcome.body);
    const parsed = JSON.parse(String(content ?? '{}'));

    // Resolve the alias back to a real player id HERE, on the server, and only
    // if it is one we actually issued. An invented ref resolves to nothing.
    const realPlayerId = parsed?.candidateRef ? aliases.get(String(parsed.candidateRef)) ?? null : null;
    const recommendation = realPlayerId
      ? (state.candidates ?? []).find((candidate) => candidate.playerId === realPlayerId) ?? null
      : null;

    return {
      ...base,
      status: recommendation ? 'MODEL_ANSWERED' : 'INDETERMINATE',
      layer2,
      recommendation,
      layer3: {
        position: parsed?.position ?? 'INDETERMINATE',
        reasons: Array.isArray(parsed?.reasons) ? parsed.reasons.slice(0, 8) : [],
        reversalConditions: Array.isArray(parsed?.reversalConditions) ? parsed.reversalConditions.slice(0, 8) : [],
        unresolved: Array.isArray(parsed?.unresolved) ? parsed.unresolved.slice(0, 8) : [],
      },
      egress: { transmitted: true, receipt: outcome.receipt },
    };
  } catch (error) {
    return {
      ...base,
      status: 'AI_UNAVAILABLE',
      layer2,
      unresolved: [error instanceof Error ? error.message : 'Model reasoning unavailable'],
    };
  }
}

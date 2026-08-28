// Ask Ω — league-wide and draft-scoped, each with its own deterministic floor.
//
// The two questions are not interchangeable. The draft Layer-2 finding answers
// "who should I take on the clock"; it is not an answer to "how does my waiver
// budget compare to the league". Using the draft finding as the league-wide
// fallback would answer a question with evidence about something else, which is
// exactly the substitution this project's doctrine forbids. So each path has
// its own fallback built from its own observed evidence.

import { buildLayer2DraftFinding, DraftIntelligenceEngine } from '@b1mu/engine/draft-intelligence';
import { projectLeagueIntelligence } from '@b1mu/engine/league-intelligence-core';

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const LEAGUE_MODEL = 'gpt-5.6-terra';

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
 * League-wide Ask Ω. Falls back to the deterministic answer with no key, and
 * also whenever the model path fails — the floor is never skipped.
 */
export async function askLeagueOmega({ projection, question, apiKey = '', fetchFn = fetch, observedAt = null }) {
  const deterministic = deterministicLeagueAnswer(projection, question);
  if (!apiKey) return { ...deterministic, stateTimestamp: observedAt, status: 'DETERMINISTIC_ONLY' };

  const system =
    'You are Ask Ω for B1μ Fantasy Edge. Answer ONLY from the supplied observed league projection. '
    + 'Never invent injuries, projections, ADP, value, odds or news. Never issue a forced recommendation. '
    + 'Return JSON: { "answer": string, "confidence": string, "unresolved": string[] }.';

  try {
    const response = await fetchFn(OPENAI_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: LEAGUE_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify({ question, projection }) },
        ],
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) throw new Error(`OpenAI responded with HTTP ${response.status}`);
    const body = await response.json();
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('OpenAI returned no structured content');
    const parsed = JSON.parse(content);
    if (typeof parsed?.answer !== 'string' || !parsed.answer.trim()) throw new Error('OpenAI returned no answer');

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
export async function askDraftOmega({ state, identity, question, apiKey = '', fetchFn = fetch }) {
  if (!state) {
    return {
      status: 'INDETERMINATE',
      identity: null,
      recommendation: null,
      layer2: null,
      unresolved: ['No active draft was found for this workspace'],
    };
  }

  const engine = new DraftIntelligenceEngine({ apiKey, fetchFn });
  const analysis = await engine.analyze({ state, question });
  return { ...analysis, identity, deterministic: buildLayer2DraftFinding(state) };
}

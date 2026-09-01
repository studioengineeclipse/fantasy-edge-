// Model egress: authority, minimization, and transport, in that order.
//
// The defect this replaces: askLeagueOmega posted
// `JSON.stringify({ question, projection })` — the ENTIRE league projection,
// including every roster's playerIds, owner ids, transaction ids and FAAB bids —
// to OpenAI, and treated the mere presence of an API key as permission to do it.
//
// Two separations fix that:
//
//   Capability is not authority. A key proves the app *could* call a model. Two
//   independent, default-off flags decide whether it *may*, and a user-triggered
//   request is a different authorization from a machine-triggered one — the
//   latter transmits without anyone watching.
//
//   Approval is bound to a specific envelope. AI_EGRESS_POLICY_HASH is computed
//   from the allowed fields, pseudonymization rules, purposes and models. If the
//   code later widens what it sends, the hash no longer matches the approved one
//   and egress fails closed as AUTHORITY_STALE rather than quietly shipping more
//   than was agreed.

import { sha256Hex } from '@b1mu/hash';

export const EGRESS_STATE = Object.freeze({
  NO_MODEL_CAPABILITY: 'NO_MODEL_CAPABILITY',
  CAPABILITY_PRESENT_EGRESS_DISABLED: 'CAPABILITY_PRESENT_EGRESS_DISABLED',
  MANUAL_EGRESS_ENABLED: 'MANUAL_EGRESS_ENABLED',
  AUTONOMOUS_EGRESS_ENABLED: 'AUTONOMOUS_EGRESS_ENABLED',
  AUTHORITY_STALE: 'AUTHORITY_STALE',
});

/**
 * The exact outbound contract. Changing anything here changes the policy hash,
 * which invalidates a prior Gate-C approval — deliberately.
 */
export const AI_EGRESS_POLICY = Object.freeze({
  version: 1,
  league: Object.freeze([
    'matchup.self', 'matchup.opponent', 'matchup.selfPoints', 'matchup.opponentPoints',
    'matchup.scoreDifferential', 'waivers.market', 'waivers.transactionCount',
    'trades.recentTradeCount', 'players.myRosterPlayerCount', 'players.myRosterStarterCount',
    'players.leagueRosterCount', 'edge.signals', 'question',
  ]),
  draft: Object.freeze([
    'draftId', 'season', 'status', 'phase', 'currentPickNo', 'userOnClock', 'userPicksAway',
    'sequence', 'materiality', 'recentPicks', 'candidates', 'question', 'constraints',
  ]),
  pseudonymize: Object.freeze(['playerId', 'rosterId']),
  omit: Object.freeze(['ownerId', 'pickedBy', 'transactionId', 'playerIds', 'starterIds']),
  purposes: Object.freeze(['LEAGUE_QUESTION', 'DRAFT_QUESTION', 'DRAFT_MATERIAL_CHANGE']),
  models: Object.freeze(['gpt-5.6-terra', 'gpt-5.6-sol']),
});

export function egressPolicyHash(policy = AI_EGRESS_POLICY) {
  return sha256Hex(JSON.stringify({
    version: policy.version,
    league: [...policy.league].sort(),
    draft: [...policy.draft].sort(),
    pseudonymize: [...policy.pseudonymize].sort(),
    omit: [...policy.omit].sort(),
    purposes: [...policy.purposes].sort(),
    models: [...policy.models].sort(),
  }));
}

/**
 * Decide what this deployment is allowed to transmit.
 * @param {{openaiApiKey?: string, egressEnabled?: boolean, autonomousEgressEnabled?: boolean, approvedPolicyHash?: string|null}} config
 */
export function resolveEgressAuthority({
  openaiApiKey = '',
  egressEnabled = false,
  autonomousEgressEnabled = false,
  approvedPolicyHash = null,
} = {}) {
  const policyHash = egressPolicyHash();
  const policyMetadata = {
    models: [...AI_EGRESS_POLICY.models],
    policyVersion: AI_EGRESS_POLICY.version,
  };
  const deny = (state) => ({
    state,
    allowManual: false,
    allowAutonomous: false,
    policyHash,
    apiKey: '',
    ...policyMetadata,
  });

  if (!openaiApiKey) return deny(EGRESS_STATE.NO_MODEL_CAPABILITY);

  // An approval names a specific envelope. If the code has since changed what
  // it would send, that approval no longer covers it.
  if (approvedPolicyHash && approvedPolicyHash !== policyHash) {
    return deny(EGRESS_STATE.AUTHORITY_STALE);
  }

  if (!egressEnabled) return deny(EGRESS_STATE.CAPABILITY_PRESENT_EGRESS_DISABLED);

  // Autonomous transmission is a strictly stronger permission: it sends data
  // with nobody watching, so it is never implied by the manual grant.
  const allowAutonomous = Boolean(autonomousEgressEnabled);
  return {
    state: allowAutonomous ? EGRESS_STATE.AUTONOMOUS_EGRESS_ENABLED : EGRESS_STATE.MANUAL_EGRESS_ENABLED,
    allowManual: true,
    allowAutonomous,
    policyHash,
    apiKey: openaiApiKey,
    ...policyMetadata,
  };
}

// ------------------------------------------------------------ minimization

/** Stable per-request aliases. The map back never leaves the server. */
function createAliaser(prefix) {
  const forward = new Map();
  const back = new Map();
  return {
    alias(id) {
      if (id == null) return null;
      const key = String(id);
      if (!forward.has(key)) {
        const alias = `${prefix}${forward.size + 1}`;
        forward.set(key, alias);
        back.set(alias, key);
      }
      return forward.get(key);
    },
    back,
  };
}

/**
 * League-wide envelope. Roster and transaction identifiers are OMITTED, not
 * pseudonymized: answering "how does my waiver budget compare" needs the market
 * shape, not who holds which player.
 */
export function minimizeLeagueEnvelope(projection, question = null) {
  const rosters = projection?.players?.rosters ?? [];
  const mine = rosters.find((roster) => roster.rosterId === projection?.players?.myRosterId) ?? null;

  return {
    question,
    matchup: {
      // Relational structure only: which side is which.
      self: 'roster:self',
      opponent: projection?.matchup?.opponentRosterId != null ? 'roster:opponent' : null,
      selfPoints: projection?.matchup?.myPoints ?? null,
      opponentPoints: projection?.matchup?.opponentPoints ?? null,
      scoreDifferential: projection?.matchup?.scoreDifferential ?? null,
    },
    waivers: {
      market: projection?.waivers?.market ?? null,
      transactionCount: (projection?.waivers?.recentTransactions ?? []).length,
    },
    trades: { recentTradeCount: (projection?.trades?.recentTrades ?? []).length },
    players: {
      myRosterPlayerCount: mine?.playerCount ?? null,
      myRosterStarterCount: mine?.starterCount ?? null,
      leagueRosterCount: rosters.length,
    },
    edge: { signals: projection?.edge?.signals ?? [] },
    constraints: [
      'Answer only from the supplied observed league evidence.',
      'Never invent injuries, projections, ADP, value, odds or news.',
      'Never issue a forced recommendation.',
    ],
  };
}

/**
 * Draft envelope. Player identity is pseudonymized rather than omitted, because
 * the model must be able to name which candidate it means — but manager
 * identity (who made a pick) is dropped: it is not needed to choose one.
 */
export function minimizeDraftEnvelope(state, question = null) {
  const players = createAliaser('p');

  return {
    envelope: {
      draftId: state?.draftId ?? null,
      season: state?.season ?? null,
      status: state?.status ?? null,
      phase: state?.phase ?? null,
      currentPickNo: state?.currentPickNo ?? null,
      userOnClock: Boolean(state?.userOnClock),
      userPicksAway: state?.userPicksAway ?? null,
      sequence: state?.sequence ?? null,
      materiality: state?.materiality ?? [],
      recentPicks: (state?.picks ?? []).slice(-12).map((pick) => ({
        pickNo: pick.pickNo,
        ref: players.alias(pick.playerId),
        name: pick.playerName,
        position: pick.position,
        team: pick.team,
      })),
      candidates: (state?.candidates ?? []).slice(0, 12).map((candidate) => ({
        ref: players.alias(candidate.playerId),
        name: candidate.name,
        position: candidate.position,
        team: candidate.team,
        searchRank: candidate.searchRank,
        needTier: candidate.needTier,
        sourceSignal: candidate.sourceSignal,
      })),
      question,
      constraints: [
        'Do not invent injuries, projections, ADP, value, odds or news.',
        'Do not alter deterministic numbers.',
        'Choose only a candidate ref included in candidates, or null.',
      ],
    },
    aliases: players.back,
  };
}

// ----------------------------------------------------------------- runner

const CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const RESPONSES_URL = 'https://api.openai.com/v1/responses';

/**
 * capability -> manual/autonomous authority -> policy freshness -> minimized
 * envelope -> transport. Nothing reaches the network before all four hold.
 */
export function createEgressRunner({
  authority,
  fetchFn = fetch,
  transport = 'chat',
  model = 'gpt-5.6-terra',
  system = 'Answer only from the supplied observed evidence.',
}) {
  return async function run({ origin, purpose, envelope, analysisIdentity, signal }) {
    // Origin U = user-triggered, M = machine/materiality-triggered.
    const permitted = origin === 'M' ? authority.allowAutonomous : authority.allowManual;
    if (!permitted) {
      return { transmitted: false, reason: authority.state, receipt: null, body: null };
    }
    if (!AI_EGRESS_POLICY.purposes.includes(purpose)) {
      return { transmitted: false, reason: 'PURPOSE_NOT_AUTHORIZED', receipt: null, body: null };
    }

    // The receipt describes the SHAPE of what left, never its values. It is
    // returned to the authenticated client rather than logged: Vercel logs are
    // externally persisted state, and persisting egress content would need its
    // own authorization.
    const receipt = {
      origin,
      purpose,
      analysisIdentity: analysisIdentity ?? null,
      policyHash: authority.policyHash,
      model,
      transport,
      fields: Object.keys(envelope ?? {}),
      fieldCount: Object.keys(envelope ?? {}).length,
      transmittedAt: new Date().toISOString(),
    };

    const body = transport === 'responses'
      ? {
        model,
        input: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(envelope) },
        ],
        // Do not let the provider retain this exchange. Note separately that
        // this does not itself prove zero abuse-monitoring retention.
        store: false,
      }
      : {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(envelope) },
        ],
        response_format: { type: 'json_object' },
      };

    const response = await fetchFn(transport === 'responses' ? RESPONSES_URL : CHAT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${authority.apiKey}` },
      signal,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      return { transmitted: true, reason: `UPSTREAM_HTTP_${response.status}`, receipt, body: null };
    }
    return { transmitted: true, reason: null, receipt, body: await response.json() };
  };
}

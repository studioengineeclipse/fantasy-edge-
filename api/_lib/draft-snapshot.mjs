// Stateless server-side reconstruction of authoritative draft state.
//
// In the recovered Manus app, askDraftOmega() worked because a long-lived
// server runtime already owned the draft state. Moving the deterministic engine
// into the browser removes that. The browser's own view must NOT become trusted
// server evidence — a client could propose any candidate list it liked, and the
// model would then reason over attacker-shaped input.
//
// So the server rebuilds the state itself, from Sleeper, on every ask:
//
//   prefs -> immutable Sleeper user_id -> current draft -> COMPLETE picks
//         -> traded picks -> bounded player inputs -> createDraftState(null)
//
// It returns the semantic identity of what it analyzed so the browser can
// discard an answer that no longer describes the draft on screen. Identity is
// workspace + draftId + sequence + semanticHash, never stateVersion:
// stateVersion counts
// the observations a particular runtime happened to make, so a fresh server
// rebuild and a long-running browser legitimately disagree on it while
// describing identical Sleeper facts.

import {
  DraftPickIntegrityError,
  createDraftSemanticIdentity,
  createDraftState,
} from '@b1mu/engine/live-draft-core';
import { SleeperDraftClient } from '@b1mu/engine/sleeper-draft-client';
import { REQUIREMENT, observeSource, rollupEvidence } from '@b1mu/engine/source-evidence';

/**
 * Every one of these is REQUIRED for a *verified* board.
 *
 * Traded picks in particular: they participate in semanticHash, so an
 * unavailable traded-picks read is not epistemically equivalent to an observed
 * empty one. Player evidence is required too — Ω candidate reasoning is
 * meaningless without the available-player universe.
 */
const DRAFT_SOURCE_SPEC = [
  { name: 'draft', requirement: REQUIREMENT.REQUIRED },
  { name: 'picks', requirement: REQUIREMENT.REQUIRED },
  { name: 'tradedPicks', requirement: REQUIREMENT.REQUIRED },
  { name: 'players', requirement: REQUIREMENT.REQUIRED },
];

/** The content identity of a draft observation. */
export function semanticIdentity(state, workspace = null) {
  return createDraftSemanticIdentity(state, workspace);
}

export function identityMatches(a, b) {
  if (!a || !b) return false;
  return a.workspace === b.workspace
    && a.draftId === b.draftId
    && Number(a.sequence) === Number(b.sequence)
    && a.semanticHash === b.semanticHash;
}

/**
 * Rebuild authoritative draft state from Sleeper with no prior local history.
 *
 * Takes an ALREADY-AUTHORIZED draft. This function used to accept a bare
 * `draftId` and, with none supplied, discover one from every draft the user had
 * that season — which meant it could reach outside the caller's validated
 * workspace envelope. Authority now lives entirely in the router; this builder
 * only observes what it is handed.
 *
 * @param {object} input
 * @param {string} input.sleeperUserId  Resolved Sleeper user id (never a client claim)
 * @param {number|string|null} [input.userRosterId] League-observed roster identity
 * @param {string|null} [input.userRosterStatus] Resolution status for the roster observation
 * @param {object} input.draft          Pre-authorized draft record
 * @param {SleeperDraftClient} [input.client]
 */
export async function buildDraftSnapshot({
  sleeperUserId, userRosterId = null, userRosterStatus = null,
  draft, client = new SleeperDraftClient(),
}) {
  if (!sleeperUserId) throw new Error('sleeperUserId is required to rebuild draft state');
  if (!draft) return { draft: null, state: null, identity: null, evidence: null };
  if (!draft.draft_id) throw new Error('buildDraftSnapshot requires an authorized draft record');

  // Complete picks, not a delta: this rebuild has no prior state to extend.
  // Draft, picks and traded picks are all authority-critical, so each is
  // observed under evidence and a failure is never rendered as "none exist" —
  // traded picks feed semanticHash, so an unavailable read silently treated as
  // [] would produce a confidently wrong board identity.
  const [liveDraft, picks, tradedPicks, players] = await Promise.all([
    observeSource('draft', () => client.getDraft(draft.draft_id)),
    observeSource('picks', () => client.getDraftPicks(draft.draft_id)),
    observeSource('tradedPicks', () => client.getDraftTradedPicks(draft.draft_id)),
    observeSource('players', () => client.getActiveFantasyPlayers()),
  ]);

  const observations = [liveDraft, picks, tradedPicks, players];
  const rollup = rollupEvidence(DRAFT_SOURCE_SPEC, observations);

  // Without complete authority-critical evidence there is no verified board to
  // reason about. Returning a partial one would let Ω recommend a pick from a
  // board that never existed.
  if (!rollup.complete) {
    return {
      draft: liveDraft.data ?? draft,
      state: null,
      identity: null,
      evidence: { status: rollup.status, complete: false, unresolved: rollup.unresolved, observations },
      verified: false,
    };
  }

  let state;
  try {
    state = createDraftState({
      draft: liveDraft.data,
      picks: picks.data,
      tradedPicks: tradedPicks.data,
      playerMap: players.data,
      sleeperUserId,
      userRosterId,
      userRosterStatus,
      expectedDraftId: draft.draft_id,
      expectedLeagueId: draft.league_id ?? null,
      previousState: null,
    });
  } catch (error) {
    if (!(error instanceof DraftPickIntegrityError) && error?.code !== 'DRAFT_PICK_INTEGRITY') throw error;
    return {
      draft: liveDraft.data,
      state: null,
      identity: null,
      evidence: {
        status: 'IN_DOUBT',
        complete: false,
        unresolved: [{
          source: error?.details?.subject === 'draft' ? 'draft' : 'picks',
          code: error.code,
          details: error.details ?? null,
        }],
        observations,
      },
      verified: false,
    };
  }

  return {
    draft: liveDraft.data,
    state,
    identity: semanticIdentity(state, {
      userId: sleeperUserId,
      leagueId: draft.league_id ?? state.leagueId ?? null,
    }),
    evidence: { status: rollup.status, complete: true, unresolved: [], observations },
    verified: true,
  };
}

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
// draftId + sequence + semanticHash, never stateVersion: stateVersion counts
// the observations a particular runtime happened to make, so a fresh server
// rebuild and a long-running browser legitimately disagree on it while
// describing identical Sleeper facts.

import { createDraftState } from '@b1mu/engine/live-draft-core';
import { selectPrimaryDraft } from '@b1mu/engine/live-draft-projection';
import { SleeperDraftClient } from '@b1mu/engine/sleeper-draft-client';

/** The content identity of a draft observation. */
export function semanticIdentity(state) {
  if (!state) return null;
  return {
    draftId: state.draftId ?? null,
    sequence: Number(state.sequence ?? 0),
    semanticHash: state.semanticHash ?? null,
  };
}

export function identityMatches(a, b) {
  if (!a || !b) return false;
  return a.draftId === b.draftId
    && Number(a.sequence) === Number(b.sequence)
    && a.semanticHash === b.semanticHash;
}

/**
 * Rebuild authoritative draft state from Sleeper with no prior local history.
 *
 * @param {object} input
 * @param {string} input.sleeperUserId  Resolved Sleeper user id (never a client-supplied roster claim)
 * @param {string} [input.draftId]      Specific draft; otherwise the primary draft for the season
 * @param {string} [input.season]
 * @param {SleeperDraftClient} [input.client]
 */
export async function buildDraftSnapshot({ sleeperUserId, draftId = null, season = null, client = new SleeperDraftClient() }) {
  if (!sleeperUserId) throw new Error('sleeperUserId is required to rebuild draft state');

  let draft = null;
  if (draftId) {
    draft = await client.getDraft(draftId);
  } else {
    if (!season) throw new Error('season is required when no draftId is supplied');
    draft = selectPrimaryDraft(await client.getUserDrafts(sleeperUserId, season));
  }
  if (!draft) return { draft: null, state: null, identity: null };

  // Complete picks, not a delta: this rebuild has no prior state to extend.
  const [picks, tradedPicks] = await Promise.all([
    client.getDraftPicks(draft.draft_id),
    client.getDraftTradedPicks(draft.draft_id).catch(() => []),
  ]);

  const playerMap = await client.getActiveFantasyPlayers();

  const state = createDraftState({
    draft,
    picks,
    tradedPicks,
    playerMap,
    sleeperUserId,
    previousState: null,
  });

  return { draft, state, identity: semanticIdentity(state) };
}

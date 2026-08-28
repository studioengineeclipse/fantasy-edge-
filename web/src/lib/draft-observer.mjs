// Browser-side Live Draft Ω observer.
//
// This replaces the recovered server-side SSE runtime, which kept subscriber
// sets and draft state in one long-lived process. Serverless functions have no
// such process, so the deterministic engine runs here instead, against a
// stateless Sleeper proxy, at the cadence pollIntervalForDraft() already
// prescribes (750ms on the clock, 60s idle).
//
// Two invariants this module exists to hold:
//
//   1. A background tab proves nothing. iOS and Safari suspend timers in
//      backgrounded PWAs, so on every resume the observer refetches the
//      COMPLETE pick list and reconciles it against what it held, rather than
//      assuming the timer kept running. reconcileDraftPicks() throws on a
//      regressed sequence or a pick_no reused with different content, so
//      divergence fails closed and visible instead of silently corrupting the
//      board.
//
//   2. Identity is content, not history. stateVersion counts the observations
//      one runtime happened to make, so a phone that watched the whole draft
//      and a phone that just reloaded legitimately disagree on it while
//      describing identical Sleeper facts. Everything that must survive a
//      reload — cached Ω answers above all — is keyed on
//      draftId + sequence + semanticHash.

import { createDraftState, pollIntervalForDraft, reconcileDraftPicks } from '@b1mu/engine/live-draft-core';
import { shouldRunDeepDraftAnalysis } from '@b1mu/engine/live-draft-projection';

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

export function identityKey(identity) {
  return identity ? `${identity.draftId}:${identity.sequence}:${identity.semanticHash}` : null;
}

/**
 * Decide whether an Ω analysis should be launched for a newly observed state.
 * Mirrors the recovered server's onMaterialChange gate: deep triggers, plus
 * being on or near the clock. Without this, moving the engine to the browser
 * would silently drop autonomous analysis and leave Ask Ω purely manual.
 */
export function shouldRequestOmega(state) {
  if (!state) return false;
  return shouldRunDeepDraftAnalysis(state.materiality ?? [])
    || Boolean(state.userOnClock)
    || (state.userPicksAway != null && state.userPicksAway <= 3);
}

/**
 * Creates a draft observer. Transport is injected so this is testable without
 * a network, and so the caller owns the authenticated proxy calls.
 *
 * @param {object} deps
 * @param {(draftId: string) => Promise<object>} deps.fetchDraft
 * @param {(draftId: string) => Promise<Array>} deps.fetchPicks
 * @param {() => Promise<object>} deps.fetchPlayers
 * @param {string} deps.sleeperUserId
 */
export function createDraftObserver({ fetchDraft, fetchPicks, fetchPlayers, sleeperUserId }) {
  let state = null;
  let rawPicks = [];
  let playerMap = null;
  let lastError = null;

  return {
    get state() { return state; },
    get lastError() { return lastError; },
    get identity() { return semanticIdentity(state); },

    /** Poll cadence for the current phase, straight from the recovered rule. */
    interval() {
      return pollIntervalForDraft({
        status: state?.status,
        userOnClock: state?.userOnClock,
        userPicksAway: state?.userPicksAway,
      });
    },

    /**
     * Observe once. Always refetches the complete pick list — the whole point
     * is that we cannot trust our own continuity across a suspend.
     * @param {{ reconcile?: boolean }} [options]
     */
    async observe({ reconcile = true } = {}) {
      const draftId = state?.draftId ?? this.draftId;
      if (!draftId) throw new Error('draftId is required before observing');

      const [draft, picks] = await Promise.all([fetchDraft(draftId), fetchPicks(draftId)]);
      if (!playerMap) playerMap = await fetchPlayers();

      // Reconcile before adopting: this throws if Sleeper shows a regressed or
      // conflicting pick sequence, which must surface rather than be smoothed.
      let reconciliation = null;
      if (reconcile && state) {
        reconciliation = reconcileDraftPicks(rawPicks, picks, {
          draftId,
          baseStateVersion: state.stateVersion,
          preStateHash: state.stateHash,
        });
      }

      const previousIdentity = semanticIdentity(state);
      const next = createDraftState({
        draft,
        picks,
        tradedPicks: state?.tradedPicks ?? [],
        playerMap,
        sleeperUserId,
        previousState: state,
      });

      state = next;
      rawPicks = picks;
      lastError = null;

      return {
        state: next,
        identity: semanticIdentity(next),
        changed: !identityMatches(previousIdentity, semanticIdentity(next)),
        events: reconciliation?.events ?? [],
        wantsOmega: shouldRequestOmega(next),
      };
    },

    /**
     * Resume after a suspend, reload, or visibility change. Drops local
     * continuity and rebuilds from Sleeper, so multiple tabs converge on the
     * provider rather than on whichever tab stayed awake.
     */
    async resume(draftId) {
      this.draftId = draftId ?? state?.draftId;
      state = null;
      rawPicks = [];
      return this.observe({ reconcile: false });
    },

    /** Record a transport failure without discarding the last good state. */
    fail(error) {
      lastError = error instanceof Error ? error.message : String(error);
      return { state, identity: semanticIdentity(state), degraded: true };
    },

    setDraftId(draftId) { this.draftId = draftId; },
    draftId: null,
  };
}

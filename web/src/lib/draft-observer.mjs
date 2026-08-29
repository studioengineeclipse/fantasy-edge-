// Browser-side Live Draft Ω observer.
//
// Replaces the recovered server-side SSE runtime, which kept subscriber sets
// and draft state in one long-lived process. Serverless functions have no such
// process, so the deterministic engine runs here instead, against a stateless
// Sleeper proxy, at the cadence pollIntervalForDraft() prescribes.
//
// Three invariants this module exists to hold:
//
//   1. A background tab proves nothing. iOS and Safari suspend timers in
//      backgrounded PWAs, so on resume we refetch the COMPLETE pick list and
//      reconcile it against what we held.
//
//   2. A detected integrity conflict is NOT a transport hiccup. The earlier
//      version threw correctly and then had its caller catch the throw, call
//      resume(), adopt the replacement wholesale and mark the board LIVE — so
//      the unit test passed while the system did the opposite. A conflict now
//      parks the observer in IN_DOUBT holding the LAST VERIFIED board, and only
//      two independent confirming reads can move it.
//
//   3. Identity is content plus evidence, never wall-clock. stateVersion counts
//      the observations one runtime happened to make, so a phone that watched a
//      whole draft and one that just reloaded disagree on it while describing
//      identical facts. And an unavailable traded-picks read is not the same
//      subject as an observed-empty one, even though createDraftState would
//      accept [] for both.

import { createDraftState, pollIntervalForDraft, reconcileDraftPicks } from '@b1mu/engine/live-draft-core';
import { shouldRunDeepDraftAnalysis } from '@b1mu/engine/live-draft-projection';
import { sha256Hex } from '@b1mu/hash';

export const DRAFT_HEALTH = Object.freeze({
  LIVE: 'LIVE',
  DEGRADED: 'DEGRADED',
  IN_DOUBT: 'IN_DOUBT',
  RECOVERING: 'RECOVERING',
  IDLE: 'IDLE',
});

/** A reconciliation violation — a data-integrity event, not a network error. */
export class DraftIntegrityConflictError extends Error {
  constructor(message, { disputed = null } = {}) {
    super(message);
    this.name = 'DraftIntegrityConflictError';
    this.code = 'DRAFT_INTEGRITY_CONFLICT';
    this.disputed = disputed;
  }
}

// -------------------------------------------------------------- identities

export function semanticIdentity(state, workspace = null) {
  if (!state) return null;
  return {
    workspace: workspace ? `${workspace.userId}:${workspace.leagueId}` : null,
    draftId: state.draftId ?? null,
    sequence: Number(state.sequence ?? 0),
    semanticHash: state.semanticHash ?? null,
  };
}

export function identityMatches(a, b) {
  if (!a || !b) return false;
  return a.workspace === b.workspace
    && a.draftId === b.draftId
    && Number(a.sequence) === Number(b.sequence)
    && a.semanticHash === b.semanticHash;
}

export function identityKey(identity) {
  return identity
    ? `${identity.workspace ?? 'anon'}:${identity.draftId}:${identity.sequence}:${identity.semanticHash}`
    : null;
}

/**
 * Fingerprint of the evidence a board was observed under.
 *
 * Excludes every wall-clock timestamp on purpose. Including observedAt would
 * give an unchanged board a fresh analysis identity on every 750ms poll, which
 * would defeat autonomous-analysis deduplication completely. Freshness enters
 * only as a class, so a cache crossing FRESH->STALE still changes identity.
 */
export function evidenceFingerprint(sources = {}) {
  const material = Object.entries(sources)
    .map(([name, source]) => ({
      name,
      status: source.status,
      origin: source.origin ?? 'UPSTREAM',
      contentHash: source.contentHash ?? null,
      freshnessClass: source.freshnessClass ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return sha256Hex(JSON.stringify({ evidencePolicyVersion: 1, sources: material }));
}

/** ContentIdentity + EvidenceFingerprint — the true subject of an analysis. */
export function analysisIdentity(observation) {
  if (!observation?.identity) return null;
  return sha256Hex(JSON.stringify({
    content: observation.identity,
    evidence: observation.evidence?.fingerprint ?? null,
  }));
}

/**
 * Autonomous-analysis gate. Mirrors the recovered server's onMaterialChange:
 * deep triggers, plus being on or near the clock.
 */
export function shouldRequestOmega(state) {
  if (!state) return false;
  return shouldRunDeepDraftAnalysis(state.materiality ?? [])
    || Boolean(state.userOnClock)
    || (state.userPicksAway != null && state.userPicksAway <= 3);
}

// ---------------------------------------------------------------- observer

let observationCounter = 0;
const nextObservationId = () => `obs-${Date.now().toString(36)}-${(observationCounter += 1)}`;

/** Authority-critical sources: without all of them there is no verified board. */
const REQUIRED_SOURCES = ['draft', 'picks', 'tradedPicks', 'players'];

function contentHash(value) {
  return sha256Hex(JSON.stringify(value ?? null));
}

/**
 * Take one complete, independent reading of the draft.
 * Every call carries its own observationId so two reads are distinguishable
 * evidence rather than the same function invoked twice.
 */
async function readComplete({ fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers }, draftId, playerSource) {
  const observationId = nextObservationId();
  const sources = {};

  const attempt = async (name, fn, origin = 'UPSTREAM') => {
    try {
      const data = await fn();
      sources[name] = { status: 'OBSERVED', origin, data, contentHash: contentHash(data) };
    } catch (error) {
      sources[name] = {
        status: 'UNAVAILABLE',
        origin,
        data: null,
        contentHash: null,
        reasonCode: error?.status ? 'UPSTREAM_HTTP' : 'TRANSPORT_FAILURE',
      };
    }
  };

  await Promise.all([
    attempt('draft', () => fetchDraft(draftId)),
    attempt('picks', () => fetchPicks(draftId)),
    attempt('tradedPicks', () => fetchTradedPicks(draftId)),
    // The player universe is read once and the resulting SOURCE RECORD is held,
    // then reused verbatim. Re-deriving it per poll with a different origin
    // (UPSTREAM on the first read, DEVICE_CACHE afterwards) would change the
    // EvidenceFingerprint — and therefore the AnalysisIdentity — on the very
    // first poll transition, silently defeating autonomous-Ω deduplication.
    // Reusing a held observation is the same observation, so its recorded
    // origin and contentHash must not shift underneath it.
    playerSource
      ? Promise.resolve().then(() => { sources.players = playerSource; })
      : attempt('players', () => fetchPlayers()),
  ]);

  const complete = REQUIRED_SOURCES.every((name) => sources[name]?.status === 'OBSERVED');
  return { observationId, sources, complete, fingerprint: evidenceFingerprint(sources) };
}

/**
 * @param {{
 *   fetchDraft: (draftId: string) => Promise<any>,
 *   fetchPicks: (draftId: string) => Promise<any[]>,
 *   fetchTradedPicks: (draftId: string) => Promise<any[]>,
 *   fetchPlayers: () => Promise<Record<string, unknown>>,
 *   sleeperUserId: string,
 *   workspace?: { userId: string, leagueId: string | null } | null,
 * }} deps
 */
export function createDraftObserver({
  fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers, sleeperUserId, workspace = null,
}) {
  let verifiedState = null;     // last board we are willing to stand behind
  let verifiedPicks = [];
  let playerSource = null;   // the held player-universe observation, reused verbatim
  let health = DRAFT_HEALTH.IDLE;
  let disputed = null;
  let lastError = null;
  let lastEvidence = null;

  const transport = { fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers };

  const project = (reading, previousState) => createDraftState({
    draft: reading.sources.draft.data,
    picks: reading.sources.picks.data,
    tradedPicks: reading.sources.tradedPicks.data,
    playerMap: reading.sources.players.data,
    sleeperUserId,
    previousState,
  });

  const describe = (reading) => ({
    complete: reading.complete,
    fingerprint: reading.fingerprint,
    observationId: reading.observationId,
    sources: Object.fromEntries(Object.entries(reading.sources).map(([name, source]) => [name, {
      status: source.status, origin: source.origin, reasonCode: source.reasonCode ?? null,
    }])),
  });

  return {
    get state() { return verifiedState; },
    get health() { return health; },
    get disputed() { return disputed; },
    get lastError() { return lastError; },
    get evidence() { return lastEvidence; },
    get identity() { return semanticIdentity(verifiedState, workspace); },

    /** No reasoning over a board we cannot stand behind. */
    admitsAnalysis() {
      return health === DRAFT_HEALTH.LIVE && Boolean(verifiedState);
    },

    interval() {
      return pollIntervalForDraft({
        status: verifiedState?.status,
        userOnClock: verifiedState?.userOnClock,
        userPicksAway: verifiedState?.userPicksAway,
      });
    },

    async observe({ reconcile = true } = {}) {
      const draftId = verifiedState?.draftId ?? this.draftId;
      if (!draftId) throw new Error('draftId is required before observing');

      const reading = await readComplete(transport, draftId, playerSource);
      lastEvidence = describe(reading);

      if (!reading.complete) {
        // Authority-critical evidence is missing. Keep the last verified board
        // and say so; do not synthesize a board from partial reads.
        health = verifiedState ? DRAFT_HEALTH.DEGRADED : DRAFT_HEALTH.IDLE;
        lastError = 'incomplete draft evidence';
        return {
          state: verifiedState, identity: this.identity, evidence: lastEvidence,
          verified: false, changed: false, events: [], wantsOmega: false,
        };
      }

      if (playerSource === null) playerSource = reading.sources.players;

      let reconciliation = null;
      if (reconcile && verifiedState) {
        try {
          reconciliation = reconcileDraftPicks(verifiedPicks, reading.sources.picks.data, {
            draftId,
            baseStateVersion: verifiedState.stateVersion,
            preStateHash: verifiedState.stateHash,
          });
        } catch (error) {
          // Detected, and NOT adopted. The disputed read is recorded for
          // confirmation; the verified board stays on screen.
          health = DRAFT_HEALTH.IN_DOUBT;
          disputed = {
            sequence: verifiedState.sequence,
            reason: error.message,
            previousVerifiedIdentity: semanticIdentity(verifiedState, workspace),
            disputedPicks: reading.sources.picks.data,
            observationId: reading.observationId,
          };
          throw new DraftIntegrityConflictError(error.message, { disputed });
        }
      }

      const previousIdentity = semanticIdentity(verifiedState, workspace);
      const next = project(reading, reconcile ? verifiedState : null);

      verifiedState = next;
      verifiedPicks = reading.sources.picks.data;
      health = DRAFT_HEALTH.LIVE;
      disputed = null;
      lastError = null;

      const identity = semanticIdentity(next, workspace);
      return {
        state: next,
        identity,
        evidence: lastEvidence,
        verified: true,
        changed: !identityMatches(previousIdentity, identity),
        // Ordered PICK_OBSERVED events for the newly reconciled picks. Kept
        // rather than dropped: they are the audit trail of what changed.
        events: reconciliation?.events ?? [],
        wantsOmega: shouldRequestOmega(next),
      };
    },

    /**
     * Resume after suspend/reload. Still reconciles: only a genuine cold start
     * (no verified board) adopts a reading outright. Previously this cleared
     * state first, which turned every resume into an unconditional adoption.
     */
    async resume(draftId) {
      this.draftId = draftId ?? verifiedState?.draftId;
      return this.observe({ reconcile: Boolean(verifiedState) });
    },

    /**
     * Resolve an IN_DOUBT board with two independent complete observations.
     *
     * Confirmation is monotonic, not byte-identical: a live draft legitimately
     * gains picks between reads. What must agree is the disputed historical
     * prefix, with the later read a valid extension of the earlier one.
     */
    async confirmReplacement() {
      if (health !== DRAFT_HEALTH.IN_DOUBT || !disputed) {
        return { recovery: 'NOT_REQUIRED', event: null };
      }
      health = DRAFT_HEALTH.RECOVERING;
      const draftId = verifiedState?.draftId ?? this.draftId;

      const first = await readComplete(transport, draftId, playerSource);
      const second = await readComplete(transport, draftId, playerSource);

      if (!first.complete || !second.complete) {
        health = DRAFT_HEALTH.IN_DOUBT;
        return { recovery: 'UNRESOLVED', event: null };
      }

      const a = first.sources.picks.data;
      const b = second.sources.picks.data;
      const prefixLength = Math.min(a.length, b.length);
      const prefixOf = (picks) => picks.slice(0, prefixLength)
        .map((entry) => `${entry.pick_no}:${entry.player_id}`).join('|');

      // The later read must extend the earlier one, not contradict it.
      if (b.length < a.length || prefixOf(a) !== prefixOf(b)) {
        health = DRAFT_HEALTH.IN_DOUBT;
        return { recovery: 'UNRESOLVED', event: null };
      }

      const attemptOf = (reading) => ({
        observationId: reading.observationId,
        fingerprint: reading.fingerprint,
        observedAt: new Date().toISOString(),
        pickCount: reading.sources.picks.data.length,
      });

      const previousPrefix = verifiedPicks.slice(0, prefixLength)
        .map((entry) => `${entry.pick_no}:${entry.player_id}`).join('|');
      const reaffirmed = previousPrefix === prefixOf(b);

      const previousVerifiedIdentity = semanticIdentity(verifiedState, workspace);
      const corrected = project(second, null);

      if (reaffirmed) {
        // Both confirmations reproduce what we already held: the disputed read
        // was the anomaly. Restore LIVE without replacing anything.
        health = DRAFT_HEALTH.LIVE;
        disputed = null;
        return {
          recovery: 'REAFFIRMED',
          event: {
            previousVerifiedIdentity,
            disputedPrefix: disputed?.reason ?? null,
            confirmationAttempt1: attemptOf(first),
            confirmationAttempt2: attemptOf(second),
          },
        };
      }

      const event = {
        recoveryReason: 'CONFIRMED_PROVIDER_CORRECTION',
        previousVerifiedIdentity,
        disputedPrefix: prefixOf(b),
        confirmationAttempt1: attemptOf(first),
        confirmationAttempt2: attemptOf(second),
        correctedPrefixIdentity: sha256Hex(prefixOf(b)),
        latestContentIdentity: semanticIdentity(corrected, workspace),
      };

      verifiedState = corrected;
      verifiedPicks = b;
      lastEvidence = describe(second);
      health = DRAFT_HEALTH.LIVE;
      disputed = null;

      return { recovery: 'CONFIRMED_PROVIDER_CORRECTION', event };
    },

    /** Transport failure: keep the last good board, mark it degraded. */
    fail(error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (health !== DRAFT_HEALTH.IN_DOUBT) health = DRAFT_HEALTH.DEGRADED;
      return { state: verifiedState, identity: this.identity, degraded: true };
    },

    setDraftId(draftId) { this.draftId = draftId; },
    draftId: null,
  };
}

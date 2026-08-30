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

import {
  DraftPickIntegrityError,
  createDraftSemanticIdentity,
  createDraftState,
  draftPickContentHash,
  pollIntervalForDraft,
  reconcileDraftPicks,
} from '@b1mu/engine/live-draft-core';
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
  return createDraftSemanticIdentity(state, workspace);
}

export function identityMatches(a, b) {
  if (!a || !b) return false;
  return a.workspace === b.workspace
    && a.draftId === b.draftId
    && Number(a.sequence) === Number(b.sequence)
    && a.semanticHash === b.semanticHash;
}

export function currentOmegaForIdentity(omega, identity) {
  return omega && identityMatches(omega.identity, identity) ? omega : null;
}

export function identityKey(identity) {
  return identity
    ? `${identity.workspace ?? 'anon'}:${identity.draftId}:${identity.sequence}:${identity.semanticHash}`
    : null;
}

/**
 * Effect-generation fence for React (or any other async publisher).
 *
 * The observer's own attempt fence orders reads within one instance. This
 * fence covers the larger lifecycle boundary: when workspace/draft props
 * replace that instance, completions from the retired observer lose authority
 * even if they started before cleanup.
 */
export function createObserverPublicationFence() {
  let generation = 0;
  let currentObserver = null;
  return {
    activate(observer) {
      currentObserver = observer;
      return Object.freeze({ generation: (generation += 1), observer });
    },
    isCurrent(token) {
      return Boolean(token)
        && token.generation === generation
        && token.observer === currentObserver;
    },
    invalidate(token) {
      if (!this.isCurrent(token)) return false;
      generation += 1;
      currentObserver = null;
      return true;
    },
  };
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
  if (state.draftCompleted || state.phase === 'DRAFT_COMPLETE' || state.status === 'complete') return false;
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
async function readComplete(
  { fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers },
  draftId,
  playerSource,
  attemptSeq,
) {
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
  return { attemptSeq, observationId, sources, complete, fingerprint: evidenceFingerprint(sources) };
}

/**
 * @param {{
 *   fetchDraft: (draftId: string) => Promise<any>,
 *   fetchPicks: (draftId: string) => Promise<any[]>,
 *   fetchTradedPicks: (draftId: string) => Promise<any[]>,
 *   fetchPlayers: () => Promise<Record<string, unknown>>,
 *   sleeperUserId: string,
 *   userRosterId?: number|string|null,
 *   userRosterStatus?: string|null,
 *   workspace?: { userId: string, leagueId: string | null } | null,
 * }} deps
 */
export function createDraftObserver({
  fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers, sleeperUserId,
  userRosterId = null, userRosterStatus = null, workspace = null,
}) {
  let verifiedState = null;     // last board we are willing to stand behind
  let verifiedPicks = [];
  let playerSource = null;   // the held player-universe observation, reused verbatim
  let health = DRAFT_HEALTH.IDLE;
  let disputed = null;
  let lastError = null;
  let lastEvidence = null;
  let admittedAttemptSeq = 0;
  let publishedAttemptSeq = 0;

  const transport = { fetchDraft, fetchPicks, fetchTradedPicks, fetchPlayers };
  const canonicalPickOrder = (picks) => [...(Array.isArray(picks) ? picks : [])]
    .sort((a, b) => Number(a?.pick_no) - Number(b?.pick_no));

  const project = (reading, previousState, expectedDraftId) => createDraftState({
    draft: reading.sources.draft.data,
    picks: reading.sources.picks.data,
    tradedPicks: reading.sources.tradedPicks.data,
    playerMap: reading.sources.players.data,
    sleeperUserId,
    userRosterId,
    userRosterStatus,
    expectedDraftId,
    expectedLeagueId: workspace?.leagueId ?? null,
    previousState,
  });

  const describe = (reading) => ({
    complete: reading.complete,
    attemptSeq: reading.attemptSeq,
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
    get publishedAttemptSeq() { return publishedAttemptSeq; },

    /** No reasoning over a board we cannot stand behind. */
    admitsAnalysis() {
      return health === DRAFT_HEALTH.LIVE
        && Boolean(verifiedState)
        && !verifiedState.draftCompleted
        && verifiedState.phase !== 'DRAFT_COMPLETE'
        && verifiedState.status !== 'complete';
    },

    interval() {
      if (!verifiedState) return health === DRAFT_HEALTH.DEGRADED ? 3000 : 5000;
      return pollIntervalForDraft({
        status: verifiedState?.status,
        userOnClock: verifiedState?.userOnClock,
        userPicksAway: verifiedState?.userPicksAway,
      });
    },

    async observe({ reconcile = true } = {}) {
      const draftId = verifiedState?.draftId ?? this.draftId;
      if (!draftId) throw new Error('draftId is required before observing');

      // Admission order, not completion time, determines whether an observation
      // may publish. The sequence is assigned synchronously before any source
      // await so a slow older read cannot look newer merely by finishing last.
      const attemptSeq = (admittedAttemptSeq += 1);
      const reading = await readComplete(transport, draftId, playerSource, attemptSeq);

      if (attemptSeq < publishedAttemptSeq) {
        return {
          state: verifiedState,
          identity: this.identity,
          evidence: lastEvidence,
          verified: health === DRAFT_HEALTH.LIVE && Boolean(verifiedState),
          changed: false,
          events: [],
          wantsOmega: false,
          attemptSeq,
          superseded: true,
        };
      }

      lastEvidence = describe(reading);

      if (!reading.complete) {
        // Authority-critical evidence is missing. Keep the last verified board
        // and say so; do not synthesize a board from partial reads.
        const unavailable = REQUIRED_SOURCES.filter(
          (name) => reading.sources[name]?.status !== 'OBSERVED',
        );
        if (health !== DRAFT_HEALTH.IN_DOUBT && health !== DRAFT_HEALTH.RECOVERING) {
          health = DRAFT_HEALTH.DEGRADED;
        }
        lastError = `draft evidence unavailable: ${unavailable.join(', ')}`;
        publishedAttemptSeq = attemptSeq;
        return {
          state: verifiedState, identity: this.identity, evidence: lastEvidence,
          verified: false, changed: false, events: [], wantsOmega: false,
          attemptSeq, superseded: false,
        };
      }

      if (playerSource === null) playerSource = reading.sources.players;

      // Once a contradiction has opened the recovery gate, an ordinary poll
      // cannot close it with one agreeable reading. Route the caller back
      // through confirmReplacement(), which requires two independent complete
      // reads and publishes their evidence together.
      if (health === DRAFT_HEALTH.IN_DOUBT && disputed) {
        publishedAttemptSeq = attemptSeq;
        throw new DraftIntegrityConflictError(
          'Draft recovery requires two independent confirmation reads',
          { disputed },
        );
      }

      let reconciliation = null;
      let next;
      try {
        // Project first so cold starts cross the same strict pick-integrity
        // boundary as incremental reads. Nothing is committed until both the
        // full projection and prior-prefix reconciliation have succeeded.
        next = project(reading, reconcile ? verifiedState : null, draftId);
        if (reconcile && verifiedState) {
          reconciliation = reconcileDraftPicks(verifiedPicks, reading.sources.picks.data, {
            draftId,
            baseStateVersion: verifiedState.stateVersion,
            preStateHash: verifiedState.stateHash,
          });
        }
      } catch (error) {
        if (error instanceof DraftPickIntegrityError || error?.code === 'DRAFT_PICK_INTEGRITY'
            || reconcile) {
          // Detected, and NOT adopted. The disputed read is recorded for
          // confirmation; the verified board stays on screen.
          health = DRAFT_HEALTH.IN_DOUBT;
          publishedAttemptSeq = attemptSeq;
          disputed = {
            sequence: verifiedState?.sequence ?? 0,
            reason: error.message,
            previousVerifiedIdentity: semanticIdentity(verifiedState, workspace),
            disputedPicks: canonicalPickOrder(reading.sources.picks.data),
            observationId: reading.observationId,
            attemptSeq,
          };
          throw new DraftIntegrityConflictError(error.message, { disputed });
        }
        throw error;
      }

      const previousIdentity = semanticIdentity(verifiedState, workspace);

      verifiedState = next;
      verifiedPicks = canonicalPickOrder(reading.sources.picks.data);
      health = DRAFT_HEALTH.LIVE;
      disputed = null;
      lastError = null;
      publishedAttemptSeq = attemptSeq;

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
        attemptSeq,
        superseded: false,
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

      const firstAttemptSeq = (admittedAttemptSeq += 1);
      const first = await readComplete(transport, draftId, playerSource, firstAttemptSeq);
      const secondAttemptSeq = (admittedAttemptSeq += 1);
      const second = await readComplete(transport, draftId, playerSource, secondAttemptSeq);

      if (secondAttemptSeq < publishedAttemptSeq) {
        return { recovery: 'SUPERSEDED', event: null, attemptSeq: secondAttemptSeq };
      }

      const unresolved = (reason) => {
        health = DRAFT_HEALTH.IN_DOUBT;
        lastEvidence = describe(second);
        lastError = reason;
        publishedAttemptSeq = secondAttemptSeq;
        return { recovery: 'UNRESOLVED', event: null, reason };
      };

      if (!first.complete || !second.complete) {
        return unresolved('confirmation evidence is incomplete');
      }

      const samePickPrefix = (prefix, candidate) => prefix.every(
        (entry, index) => draftPickContentHash(entry) === draftPickContentHash(candidate[index]),
      );
      const prefixIdentity = (picks, length = picks.length) => sha256Hex(
        JSON.stringify(canonicalPickOrder(picks).slice(0, length).map(draftPickContentHash)),
      );

      let confirmedState;
      try {
        // Both reads cross the full grain/range/contiguity boundary. The second
        // state is projected against the last verified state so recovery can
        // never rewind the published stateVersion.
        project(first, verifiedState, draftId);
        confirmedState = project(second, verifiedState, draftId);
      } catch (error) {
        return unresolved(error instanceof Error ? error.message : String(error));
      }

      // Provider array order is not draft authority. Both snapshots passed the
      // strict pick_no validator above, so compare their canonical sequences.
      const a = canonicalPickOrder(first.sources.picks.data);
      const b = canonicalPickOrder(second.sources.picks.data);

      // The later read must extend the earlier one, not contradict it.
      // It also cannot delete an already verified pick: provider correction is
      // permitted, provider history regression is not.
      if (b.length < a.length || b.length < verifiedPicks.length || !samePickPrefix(a, b)) {
        return unresolved('confirmation reads do not prove one monotonic history');
      }

      const attemptOf = (reading) => ({
        attemptSeq: reading.attemptSeq,
        observationId: reading.observationId,
        fingerprint: reading.fingerprint,
        observedAt: new Date().toISOString(),
        pickCount: reading.sources.picks.data.length,
      });

      const previousVerifiedIdentity = semanticIdentity(verifiedState, workspace);
      const disputedReason = disputed.reason;
      const disputedPrefix = prefixIdentity(disputed.disputedPicks ?? []);
      const reaffirmed = samePickPrefix(verifiedPicks, b);
      const recovery = reaffirmed ? 'REAFFIRMED' : 'CONFIRMED_PROVIDER_CORRECTION';

      const event = {
        recoveryReason: recovery,
        previousVerifiedIdentity,
        disputeReason: disputedReason,
        disputedPrefix,
        confirmationAttempt1: attemptOf(first),
        confirmationAttempt2: attemptOf(second),
        confirmedPrefixIdentity: prefixIdentity(b),
        latestContentIdentity: semanticIdentity(confirmedState, workspace),
      };

      // Reaffirmation still publishes the second reading: it may contain picks
      // that arrived while the original prefix was being confirmed.
      verifiedState = confirmedState;
      verifiedPicks = b;
      lastEvidence = describe(second);
      health = DRAFT_HEALTH.LIVE;
      disputed = null;
      lastError = null;
      publishedAttemptSeq = secondAttemptSeq;

      return { recovery, event };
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

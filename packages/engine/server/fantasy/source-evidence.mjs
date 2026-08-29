// Source evidence — a real boundary, not a convention.
//
// The defect this exists to kill: a failed Sleeper read was being caught and
// replaced with `[]`, then reported alongside `latestSync.status: "completed"`
// and `freshness: "LIVE"`. Downstream, "the provider failed" and "the provider
// observed nothing" became indistinguishable, so the UI confidently rendered
// "no current matchup" when the truth was "we never found out".
//
// Two rules make that impossible to express:
//
//   1. UNAVAILABLE / NOT_ATTEMPTED carry `data: null`. Only OBSERVED carries an
//      array, and an OBSERVED `[]` genuinely means the provider returned none.
//   2. Completeness is computed over the REQUIRED source set, not over whatever
//      happened to be attempted. If a dependency failure means a required
//      source was never attempted, the procedure is incomplete — even though
//      every source that *was* attempted looks clean.
//
// Completeness and freshness stay orthogonal. OBSERVED/PARTIAL/UNAVAILABLE says
// how complete the observation was; LIVE/STALE/OFFLINE says how current the last
// verified observation is. A fresh partial result is not stale, and a complete
// old result is not incomplete.

import { sha256Hex } from '@b1mu/hash';

export const EVIDENCE_STATUS = Object.freeze({
  OBSERVED: 'OBSERVED',
  UNAVAILABLE: 'UNAVAILABLE',
  NOT_ATTEMPTED: 'NOT_ATTEMPTED',
  OUT_OF_SCOPE: 'OUT_OF_SCOPE',
});

export const REQUIREMENT = Object.freeze({
  REQUIRED: 'REQUIRED',
  OPTIONAL: 'OPTIONAL',
});

export const REASON_CODE = Object.freeze({
  TRANSPORT_FAILURE: 'TRANSPORT_FAILURE',
  UPSTREAM_HTTP: 'UPSTREAM_HTTP',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
});

/**
 * Classify a thrown error into a normalized reason code. Raw exception strings
 * never become part of the evidence contract — they vary by runtime, can carry
 * upstream detail we should not surface, and cannot be reasoned about.
 */
function classify(error) {
  if (error && typeof error.status === 'number' && error.status > 0) return REASON_CODE.UPSTREAM_HTTP;
  if (error instanceof TypeError) {
    // A TypeError from our own validators means the payload was structurally
    // wrong; one from fetch means the request never completed.
    return /missing|invalid|must be|expected/i.test(error.message ?? '')
      ? REASON_CODE.INVALID_PAYLOAD
      : REASON_CODE.TRANSPORT_FAILURE;
  }
  if (error && /invalid|malformed|missing/i.test(error.message ?? '')) return REASON_CODE.INVALID_PAYLOAD;
  return REASON_CODE.TRANSPORT_FAILURE;
}

function record({ name, status, data = null, reasonCode = null, blockedBy = null, origin = 'UPSTREAM', extra = {} }) {
  return {
    name,
    status,
    data,
    reasonCode,
    blockedBy,
    origin,
    attemptedAt: new Date().toISOString(),
    observedAt: status === EVIDENCE_STATUS.OBSERVED ? new Date().toISOString() : null,
    ...extra,
  };
}

/**
 * Attempt one source read and record the outcome as evidence.
 * @param {string} name
 * @param {() => Promise<unknown>} fn
 */
export async function observeSource(name, fn, { origin = 'UPSTREAM' } = {}) {
  try {
    const data = await fn();
    return record({ name, status: EVIDENCE_STATUS.OBSERVED, data, origin });
  } catch (error) {
    return record({ name, status: EVIDENCE_STATUS.UNAVAILABLE, reasonCode: classify(error), origin });
  }
}

/** A source that was never attempted because a dependency failed. */
observeSource.blocked = (name, blockedBy) => record({
  name,
  status: EVIDENCE_STATUS.NOT_ATTEMPTED,
  reasonCode: REASON_CODE.DEPENDENCY_UNAVAILABLE,
  blockedBy,
});

/**
 * A source deliberately not fetched — a design decision, not a failure. Without
 * this distinction the server's intentional choice to skip the multi-megabyte
 * player universe would pin every sync to PARTIAL forever.
 */
observeSource.outOfScope = (name, note = null) => record({
  name,
  status: EVIDENCE_STATUS.OUT_OF_SCOPE,
  extra: { note },
});

/** A value the caller already holds, recorded as evidence (e.g. device cache). */
observeSource.of = (name, data, { origin = 'UPSTREAM', freshnessClass = null } = {}) => record({
  name,
  status: EVIDENCE_STATUS.OBSERVED,
  data,
  origin,
  extra: freshnessClass ? { freshnessClass } : {},
});

/**
 * Array accessor for projectors. Returns [] for a non-observed source so
 * downstream code does not crash — but the caller must have already recorded
 * and propagated the status, because after this point the difference is gone.
 */
export function unwrapObserved(observation) {
  return observation?.status === EVIDENCE_STATUS.OBSERVED && Array.isArray(observation.data)
    ? observation.data
    : [];
}

/**
 * Roll completeness up over the declared REQUIRED set.
 * @param {Array<{name: string, requirement: string}>} spec
 * @param {Array<object>} observations
 */
export function rollupEvidence(spec, observations) {
  const byName = new Map(observations.map((observation) => [observation.name, observation]));
  const unresolved = [];
  const degraded = [];

  let requiredTotal = 0;
  let requiredObserved = 0;

  for (const { name, requirement } of spec) {
    const observation = byName.get(name);
    const status = observation?.status ?? EVIDENCE_STATUS.NOT_ATTEMPTED;
    const isObserved = status === EVIDENCE_STATUS.OBSERVED;

    if (requirement === REQUIREMENT.REQUIRED) {
      requiredTotal += 1;
      if (isObserved) requiredObserved += 1;
      else {
        const because = observation?.blockedBy ? ` (blocked by ${observation.blockedBy})` : '';
        const why = observation?.reasonCode ? `: ${observation.reasonCode}` : '';
        unresolved.push(`${name} is ${status}${why}${because}`);
      }
    } else if (!isObserved && status !== EVIDENCE_STATUS.OUT_OF_SCOPE) {
      degraded.push(name);
    }
  }

  const complete = requiredObserved === requiredTotal;
  const status = complete
    ? 'OBSERVED'
    : requiredObserved === 0 ? 'UNAVAILABLE' : 'PARTIAL';

  return { status, complete, unresolved, degraded, requiredObserved, requiredTotal };
}

/**
 * The identity input derived from evidence.
 *
 * Deliberately excludes wall-clock timestamps. Including `observedAt` would
 * give an unchanged board a different analysis identity on every 750ms poll,
 * which would defeat autonomous-analysis deduplication entirely. Freshness is
 * represented as a *class* (FRESH/STALE), so a cache crossing a policy boundary
 * does change identity while ordinary clock drift does not.
 */
export function evidenceFingerprint(observations = []) {
  const material = observations
    .map((observation) => ({
      name: String(observation.name),
      status: String(observation.status),
      origin: String(observation.origin ?? 'UPSTREAM'),
      contentHash: observation.contentHash ?? null,
      freshnessClass: observation.freshnessClass ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return sha256Hex(JSON.stringify({ evidencePolicyVersion: 1, sources: material }));
}

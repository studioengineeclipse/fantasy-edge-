// Drives the browser-side Live Draft Ω observer.
//
// Replaces the recovered useLiveDraftStream, which consumed a server SSE feed
// from an always-on runtime. Here the deterministic engine runs locally against
// the authenticated Sleeper proxy.
//
// The bug this file previously contained is worth naming, because the unit
// tests did not catch it: the observer threw correctly on a pick-sequence
// conflict, and then THIS hook caught the throw, treated it as a transport
// hiccup, called resume(), adopted the replacement board wholesale and set
// sourceHealth LIVE. The integrity guarantee was inverted at the integration
// seam while every observer test still passed.
//
// Now an integrity conflict is routed to IN_DOUBT and resolved only by
// confirmReplacement()'s two independent readings. Transport failures keep
// their own, separate path.

import { useCallback, useEffect, useRef, useState } from "react";

import {
  DRAFT_HEALTH,
  DraftIntegrityConflictError,
  analysisIdentity,
  createDraftObserver,
  createObserverPublicationFence,
  currentOmegaForIdentity,
  identityMatches,
} from "./draft-observer.mjs";
import { fetchDraft, fetchDraftPicks, fetchDraftTradedPicks, fetchPlayerUniverse } from "./sleeper-client";
import {
  analysisPolicyFingerprint,
  createIndexedDbLeaseBackend,
  createLeaseStore,
} from "@/lib/analysis-lease.mjs";

type SourceHealth = {
  status: "LIVE" | "DEGRADED" | "IN_DOUBT" | "RECOVERING" | "IDLE";
  message?: string;
};

export function useLiveDraft({
  draftId,
  sleeperUserId,
  userRosterId,
  userRosterStatus,
  leagueId,
  enabled,
  askDraftOmega,
  modelEnabled = false,
  models = [],
  egressPolicyVersion = 1,
}: {
  draftId: string | null;
  sleeperUserId: string | null;
  userRosterId?: number | string | null;
  userRosterStatus?: string | null;
  leagueId: string | null;
  enabled: boolean;
  askDraftOmega: (input: { draftId: string; question: string; origin?: "U" | "M" }) => Promise<any>;
  modelEnabled?: boolean;
  models?: string[];
  egressPolicyVersion?: number;
}) {
  const [state, setState] = useState<any>(null);
  const [omega, setOmega] = useState<any>(null);
  const [omegaRunStatus, setOmegaRunStatus] = useState<string>("IDLE");
  const [sourceHealth, setSourceHealth] = useState<SourceHealth>({ status: "IDLE" });
  const [recovery, setRecovery] = useState<any>(null);

  const observerRef = useRef<any>(null);
  const observerTokenRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickRef = useRef<any>(null);
  const omegaInFlight = useRef<any>(null);
  const publicationFenceRef = useRef<any>(null);
  if (publicationFenceRef.current === null) {
    publicationFenceRef.current = createObserverPublicationFence();
  }

  // Autonomous analysis is fenced on a device-local lease keyed by
  // workspace + draft + AnalysisIdentity + policy. A plain in-memory "last
  // analysed" ref would not survive a reload and would not exclude a second
  // tab, so a completed call could immediately re-arm on the next poll.
  const leaseStore = useRef<any>(null);
  if (leaseStore.current === null) {
    leaseStore.current = createLeaseStore({ backend: createIndexedDbLeaseBackend() });
  }
  const policy = analysisPolicyFingerprint({ modelEnabled, models, egressPolicyVersion });
  const backoffUntil = useRef(0);

  const publish = (observer: any, token: any, health?: SourceHealth) => {
    if (!publicationFenceRef.current.isCurrent(token)) return false;
    setState(observer.state);
    setOmega((current: any) => currentOmegaForIdentity(current, observer.identity));
    setSourceHealth(health ?? {
      status: observer.health,
      ...(observer.lastError ? { message: observer.lastError } : {}),
    });
    return true;
  };

  const runOmega = useCallback(async (observation: any, observer: any, token: any) => {
    if (!publicationFenceRef.current.isCurrent(token)) return;
    if (omegaInFlight.current || !draftId || !sleeperUserId) return;
    // No reasoning over a board we cannot stand behind.
    if (!observer.admitsAnalysis()) return;
    // A transient model failure backs off; it never churns at poll cadence.
    if (Date.now() < backoffUntil.current) return;

    const subject = analysisIdentity(observation);
    if (!subject) return;

    const key = {
      workspace: `${sleeperUserId}:${leagueId ?? "none"}`,
      draftId,
      analysisIdentity: subject,
      policy,
    };

    // Atomic: acquiring the lease IS the check. Returns null when another tab
    // holds it or this subject was already terminally analysed.
    const lease = await leaseStore.current.acquire(key);
    if (!lease) return;
    if (!publicationFenceRef.current.isCurrent(token)) {
      await leaseStore.current.release(key, lease);
      return;
    }

    omegaInFlight.current = token;
    setOmegaRunStatus("RECALCULATING");
    try {
      const result = await askDraftOmega({
        draftId,
        question: "Autonomous material-change analysis",
        origin: "M",
      });
      if (!publicationFenceRef.current.isCurrent(token)) {
        await leaseStore.current.commit(key, lease, { status: result?.status ?? "DONE" });
        return;
      }
      // Fence the answer on content+evidence identity, not a version counter.
      if (identityMatches(result?.identity, observation.identity)
        && identityMatches(observerRef.current?.identity, observation.identity)) {
        setOmega(result);
        setOmegaRunStatus(result?.status === "AI_UNAVAILABLE" ? "ERROR" : "READY");
      } else {
        setOmegaRunStatus("SUPERSEDED");
      }
      // Terminal either way: this subject has been analysed. The commit is
      // refused if a newer lease generation has taken over in the meantime.
      await leaseStore.current.commit(key, lease, { status: result?.status ?? "DONE" });
    } catch {
      // Release rather than commit, so a later attempt is allowed — but not
      // immediately, and never in a tight loop.
      await leaseStore.current.release(key, lease);
      if (publicationFenceRef.current.isCurrent(token)) {
        setOmegaRunStatus("ERROR");
        backoffUntil.current = Date.now() + 30_000;
      }
    } finally {
      if (omegaInFlight.current === token) omegaInFlight.current = null;
    }
  }, [askDraftOmega, draftId, leagueId, policy, sleeperUserId]);

  const schedule = useCallback((observer: any, token: any) => {
    if (!publicationFenceRef.current.isCurrent(token)) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void tickRef.current?.(observer, token), observer.interval());
  }, []);

  const tick = useCallback(async (observer: any, token: any) => {
    if (!publicationFenceRef.current.isCurrent(token)) return;
    try {
      const observed = await observer.observe();
      if (!publicationFenceRef.current.isCurrent(token)) return;
      publish(observer, token);
      // Autonomous analysis only on a genuinely new subject.
      if (observed.verified && observed.changed && observed.wantsOmega) {
        void runOmega(observed, observer, token);
      }
    } catch (error) {
      if (!publicationFenceRef.current.isCurrent(token)) return;
      if (error instanceof DraftIntegrityConflictError) {
        // A data-integrity violation, NOT a network problem. The observer is
        // already holding the last verified board; surface the doubt and try to
        // resolve it with two independent readings. Never adopt the disputed
        // read and never report LIVE here.
        setSourceHealth({
          status: "IN_DOUBT",
          message: "Sleeper returned a conflicting pick history. Holding the last verified board while confirming.",
        });
        setOmega(null);
        setOmegaRunStatus("IDLE");
        try {
          const outcome = await observer.confirmReplacement();
          if (!publicationFenceRef.current.isCurrent(token)) return;
          if (outcome.recovery === "CONFIRMED_PROVIDER_CORRECTION") {
            setRecovery(outcome.event);
            publish(observer, token, {
              status: "LIVE",
              message: "A provider correction was confirmed by two independent readings.",
            });
            // The corrected board is a different subject, so it keys to a new
            // lease automatically — nothing to reset.
          } else if (outcome.recovery === "REAFFIRMED") {
            publish(observer, token, { status: "LIVE" });
          } else {
            publish(observer, token, {
              status: "IN_DOUBT",
              message: "Confirmation readings disagreed. The board stays unverified until Sleeper settles.",
            });
          }
        } catch {
          if (!publicationFenceRef.current.isCurrent(token)) return;
          publish(observer, token, { status: "IN_DOUBT", message: "Could not confirm the disputed board." });
        }
      } else {
        const message = error instanceof Error ? error.message : "Draft observation failed";
        observer.fail(message);
        publish(observer, token, { status: "DEGRADED", message });
      }
    }
    schedule(observer, token);
  }, [runOmega, schedule]);
  tickRef.current = tick;

  useEffect(() => {
    if (!enabled || !draftId || !sleeperUserId) {
      observerRef.current = null;
      observerTokenRef.current = null;
      setState(null);
      setOmega(null);
      setOmegaRunStatus("IDLE");
      setSourceHealth({ status: "IDLE" });
      setRecovery(null);
      return undefined;
    }

    const observer = createDraftObserver({
      fetchDraft,
      fetchPicks: fetchDraftPicks,
      fetchTradedPicks: fetchDraftTradedPicks,
      fetchPlayers: fetchPlayerUniverse,
      sleeperUserId,
      userRosterId,
      userRosterStatus,
      workspace: { userId: sleeperUserId, leagueId },
    });
    observer.setDraftId(draftId);
    const token = publicationFenceRef.current.activate(observer);
    observerRef.current = observer;
    observerTokenRef.current = token;
    setState(null);
    setOmega(null);
    setOmegaRunStatus("IDLE");
    setSourceHealth({ status: "RECOVERING", message: "Establishing a verified Sleeper draft board." });
    setRecovery(null);
    omegaInFlight.current = null;
    backoffUntil.current = 0;

    void (async () => {
      try {
        const first = await observer.resume(draftId);
        if (!publicationFenceRef.current.isCurrent(token)) return;
        publish(observer, token);
        if (first.verified && first.wantsOmega) void runOmega(first, observer, token);
      } catch (error) {
        if (!publicationFenceRef.current.isCurrent(token)) return;
        if (error instanceof DraftIntegrityConflictError) {
          publish(observer, token, {
            status: "IN_DOUBT",
            message: error.message || "Conflicting authoritative draft state on load.",
          });
        } else {
          setSourceHealth({
            status: "DEGRADED",
            message: error instanceof Error ? error.message : "Could not reach the draft",
          });
        }
      }
      schedule(observer, token);
    })();

    // Waking from suspend: rebuild rather than resuming a timer we cannot prove
    // kept running. resume() reconciles, so a conflict still routes to IN_DOUBT.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !publicationFenceRef.current.isCurrent(token)) return;
      void (async () => {
        try {
          await observer.resume(draftId);
          if (!publicationFenceRef.current.isCurrent(token)) return;
          publish(observer, token);
        } catch (error) {
          if (!publicationFenceRef.current.isCurrent(token)) return;
          if (error instanceof DraftIntegrityConflictError) {
            publish(observer, token, { status: "IN_DOUBT", message: "Conflicting pick history after resume." });
          }
        }
        schedule(observer, token);
      })();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);

    return () => {
      publicationFenceRef.current.invalidate(token);
      if (observerTokenRef.current === token) observerTokenRef.current = null;
      if (observerRef.current === observer) observerRef.current = null;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId, enabled, sleeperUserId, userRosterId, userRosterStatus, leagueId]);

  /**
   * Manual Ask Ω. Repeats for the same subject are allowed — no deduplication —
   * but the response is still identity-fenced: "unfenced" means the operator may
   * ask again, not that a stale answer may be displayed for a board that moved.
   */
  const ask = useCallback(async (question: string) => {
    const observer = observerRef.current;
    const token = observerTokenRef.current;
    if (!draftId || !observer || !publicationFenceRef.current.isCurrent(token)) return;
    if (!observer.admitsAnalysis()) {
      setOmegaRunStatus("INDETERMINATE");
      return;
    }
    const at = observer.identity;
    setOmegaRunStatus("RECALCULATING");
    try {
      const result = await askDraftOmega({ draftId, question, origin: "U" });
      if (!publicationFenceRef.current.isCurrent(token)) return;
      if (identityMatches(result?.identity, at) && identityMatches(observerRef.current?.identity, at)) {
        setOmega(result);
        setOmegaRunStatus(result?.status === "AI_UNAVAILABLE" ? "ERROR" : "READY");
      } else {
        setOmegaRunStatus("SUPERSEDED");
      }
    } catch {
      if (publicationFenceRef.current.isCurrent(token)) setOmegaRunStatus("ERROR");
    }
  }, [askDraftOmega, draftId]);

  const visibleState = state?.draftId === draftId ? state : null;
  const visibleIdentity = visibleState && observerRef.current?.state === visibleState
    ? observerRef.current.identity
    : null;
  const visibleOmega = currentOmegaForIdentity(omega, visibleIdentity);

  return {
    state: visibleState,
    omega: visibleOmega,
    omegaRunStatus,
    sourceHealth,
    recovery,
    inDoubt: sourceHealth.status === DRAFT_HEALTH.IN_DOUBT || sourceHealth.status === DRAFT_HEALTH.RECOVERING,
    transport: "CLIENT_POLLING",
    ask,
  };
}

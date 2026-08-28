// Drives the browser-side Live Draft Ω observer.
//
// Replaces the recovered useLiveDraftStream, which consumed a server SSE feed
// from an always-on runtime. Here the deterministic engine runs locally against
// the authenticated Sleeper proxy, and three behaviors are load-bearing:
//
//   * The poll timer is rescheduled from pollIntervalForDraft() after every
//     observation, so cadence tracks the draft phase rather than a fixed rate.
//   * Returning to a backgrounded tab triggers resume(), not another tick: a
//     suspended timer proves nothing about what happened while it slept.
//   * Autonomous Ω analysis fires on material transitions under a single-flight
//     guard, preserving the recovered onMaterialChange behavior. Answers are
//     fenced on semantic identity, so an answer about a superseded board is
//     discarded rather than shown.

import { useCallback, useEffect, useRef, useState } from "react";

import { createDraftObserver, identityKey, identityMatches } from "./draft-observer.mjs";
import { fetchDraft, fetchDraftPicks, fetchPlayerUniverse } from "./sleeper-client";

type SourceHealth = { status: "LIVE" | "DEGRADED" | "IDLE"; message?: string };

export function useLiveDraft({
  draftId,
  sleeperUserId,
  enabled,
  askDraftOmega,
}: {
  draftId: string | null;
  sleeperUserId: string | null;
  enabled: boolean;
  askDraftOmega: (input: { draftId: string; question: string }) => Promise<any>;
}) {
  const [state, setState] = useState<any>(null);
  const [omega, setOmega] = useState<any>(null);
  const [omegaRunStatus, setOmegaRunStatus] = useState<string>("IDLE");
  const [sourceHealth, setSourceHealth] = useState<SourceHealth>({ status: "IDLE" });

  const observerRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const omegaInFlight = useRef(false);
  const stoppedRef = useRef(false);

  // Autonomous analysis, single-flighted. A draft can move faster than a model
  // round-trip, so a second request is never queued behind the first; the next
  // material transition will ask again with fresher state.
  const runOmega = useCallback(async (observed: any) => {
    if (omegaInFlight.current || !draftId) return;
    omegaInFlight.current = true;
    setOmegaRunStatus("RECALCULATING");
    try {
      const result = await askDraftOmega({ draftId, question: "Autonomous material-change analysis" });
      const current = observerRef.current?.identity;
      // Fence on content identity, not on this tab's version counter.
      if (identityMatches(result?.identity, observed.identity) && identityMatches(current, observed.identity)) {
        setOmega(result);
        setOmegaRunStatus(result?.status === "AI_UNAVAILABLE" ? "ERROR" : "READY");
      } else {
        setOmegaRunStatus("SUPERSEDED");
      }
    } catch {
      setOmegaRunStatus("ERROR");
    } finally {
      omegaInFlight.current = false;
    }
  }, [askDraftOmega, draftId]);

  const schedule = useCallback((observer: any) => {
    if (stoppedRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void tick(observer), observer.interval());
  }, []);

  const tick = useCallback(async (observer: any) => {
    if (stoppedRef.current) return;
    try {
      const observed = await observer.observe();
      setState(observed.state);
      setSourceHealth({ status: "LIVE" });
      if (observed.wantsOmega) void runOmega(observed);
    } catch (error) {
      // A reconcile failure means our local continuity is wrong, not that the
      // draft is broken — rebuild from the provider rather than giving up.
      const message = error instanceof Error ? error.message : "Draft observation failed";
      observer.fail(message);
      setSourceHealth({ status: "DEGRADED", message });
      try {
        const rebuilt = await observer.resume(draftId ?? undefined);
        setState(rebuilt.state);
        setSourceHealth({ status: "LIVE" });
      } catch {
        /* keep last good state; the next tick retries */
      }
    }
    schedule(observer);
  }, [draftId, runOmega, schedule]);

  useEffect(() => {
    if (!enabled || !draftId || !sleeperUserId) return undefined;

    stoppedRef.current = false;
    const observer = createDraftObserver({
      fetchDraft,
      fetchPicks: fetchDraftPicks,
      fetchPlayers: fetchPlayerUniverse,
      sleeperUserId,
    });
    observer.setDraftId(draftId);
    observerRef.current = observer;

    void (async () => {
      try {
        const first = await observer.resume(draftId);
        setState(first.state);
        setSourceHealth({ status: "LIVE" });
        if (first.wantsOmega) void runOmega(first);
      } catch (error) {
        setSourceHealth({
          status: "DEGRADED",
          message: error instanceof Error ? error.message : "Could not reach the draft",
        });
      }
      schedule(observer);
    })();

    // Waking from suspend: rebuild rather than resuming a timer we cannot
    // prove kept running.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || stoppedRef.current) return;
      void (async () => {
        try {
          const rebuilt = await observer.resume(draftId);
          setState(rebuilt.state);
          setSourceHealth({ status: "LIVE" });
        } catch {
          /* next tick retries */
        }
        schedule(observer);
      })();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);

    return () => {
      stoppedRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [draftId, enabled, runOmega, schedule, sleeperUserId, tick]);

  const ask = useCallback(async (question: string) => {
    if (!draftId) return;
    const observed = { identity: observerRef.current?.identity };
    setOmegaRunStatus("RECALCULATING");
    try {
      const result = await askDraftOmega({ draftId, question });
      if (identityMatches(result?.identity, observerRef.current?.identity)) {
        setOmega(result);
        setOmegaRunStatus(result?.status === "AI_UNAVAILABLE" ? "ERROR" : "READY");
      } else {
        // The board moved while the model was thinking. Showing the answer
        // anyway would attribute it to a state it never saw.
        setOmegaRunStatus("SUPERSEDED");
      }
    } catch {
      setOmegaRunStatus("ERROR");
    }
    void observed;
  }, [askDraftOmega, draftId]);

  return {
    state,
    omega,
    omegaRunStatus,
    sourceHealth,
    transport: "CLIENT_POLLING",
    identityKey: identityKey(observerRef.current?.identity ?? null),
    ask,
  };
}

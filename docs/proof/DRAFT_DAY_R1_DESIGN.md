# Fantasy Edge Draft-Day R1 Design

## Authority envelope

- User authorization: `Approve R1` on 2026-08-29.
- Repository: `studioengineeclipse/fantasy-edge-` (public).
- Immutable base: `db5d464eacaada5e3c1b137c02666028c5b5f1c9`.
- Authorized branch: `release/draft-day-2026-08-29`.
- Authorized persistent effect: one non-force branch publication containing one atomic commit.
- Recovery: `COMPENSATABLE`; the branch can be reverted or deleted, but public clones and caches cannot be recalled.
- Excluded: `main`, merge, pull request, deployment, environment variables, Supabase, Sites, Notion, and external messages.

## Evidence boundary

Claude SHA `db5d464eacaada5e3c1b137c02666028c5b5f1c9` is the exact code substrate. The Grok markdown marker is a behavioral donor only: it documents invariants and a prior runtime observation, but no Grok source tree was recovered. Grok-derived behavior is therefore implemented independently and proved against this repository's tests; it is never represented as copied source.

## P0 invariants

1. Draft progress has grain `one authoritative pick per pick_no`.
2. A usable pick history is a contiguous sequence `1..n` within `1..teams*rounds`.
3. Duplicate, missing, out-of-range, or contradictory pick numbers are integrity failures, not valid empty or partial state.
4. Every pick must carry a usable player identity, belong to the selected draft, and identify a player not already drafted.
5. Invalid cold-start state is not adopted and cannot produce recommendations.
6. A completed historical draft is not substituted for a current `drafting` or `pre_draft` draft.
7. Draft slot evidence remains one of `UNKNOWN`, `MAPPING_OBSERVED`, `PROVISIONAL`, `CORROBORATED`, or `CONFLICTED`.
8. Absence is not conflict. Two incompatible concrete slot claims are conflict.
9. On-clock and picks-away claims require a usable provisional or corroborated slot.
10. Slot evidence and consequential pick metadata participate in semantic identity.
11. A later-admitted observation may supersede an earlier one; an earlier observation that completes late may not rewind published state or health.
12. Execution receipt, observed effect, and production postcondition remain separate. R1 does not authorize deployment.
13. Browser and server bind an analysis to the same workspace-qualified semantic identity.
14. An observer retired by a draft/workspace transition may not publish after any pending await completes.
15. A completed board is historical: it cannot request, display, or return another Draft Ω recommendation.
16. A source or draft-discovery failure on cold start is `DEGRADED`, not a legitimate “no draft” state, and remains visibly retryable.

## Canonical state rules

### Draft selection

`drafting` outranks `pre_draft`. The nearest `pre_draft` start is selected when none is drafting. If neither exists, the current draft is `UNKNOWN` and the selector returns `null`; completed drafts remain history only.

### Pick integrity

The engine validates and sorts picks before deriving candidates, clock state, sequence, state version, or hashes. It rejects invalid player identities, foreign draft identities, duplicate players, and invalid pick-number grain. Consequential position and team metadata participate in the pick-content hash. Any invalid history raises a typed integrity result. The browser observer holds its last verified state and enters `IN_DOUBT`; a cold start holds no board. Server snapshots return no verified state and report `IN_DOUBT`, so deterministic and model recommendations remain inadmissible.

### Slot evidence

- `UNKNOWN`: no concrete user slot claim and no useful slot mapping.
- `MAPPING_OBSERVED`: a slot-to-roster mapping exists, but the user's roster cannot be resolved to one slot.
- `PROVISIONAL`: exactly one concrete source resolves the user's slot.
- `CORROBORATED`: `draft_order[user]` and `slot_to_roster_id[userRosterId]` resolve to the same slot.
- `CONFLICTED`: concrete sources disagree or the mapping resolves the user roster more than once.

The league roster observation supplies `userRosterId`; draft detail supplies the slot mapping. `myRosterId` remains the league-observed roster even when slot evidence is unresolved.

### Attempt fencing

Each observer read receives a synchronous monotonically increasing `attemptSeq` before any await. A result may publish only when its sequence is at least the last published sequence. Superseded attempts return a receipt-like result but do not change state, evidence, health, dispute, or recommendation eligibility.

Confirmation reads cross the same full pick validator and compare the authoritative pick content,
not only player id. The second confirmation may extend the first, but may not contradict or shorten
it. Provider array order is normalized by `pick_no` before comparison and recovery identity.
Reaffirmation publishes any extension and its evidence; provider correction is an explicit
recovery event. Both paths project from the last verified state, so `stateVersion` cannot rewind.

The React lifecycle adds a generation token outside the observer. Replacing a draft/workspace
invalidates the prior token; polling, resume, confirmation, automated Ω and manual Ω all re-check
the token after awaits before publishing. Ω output is additionally visible only while its full
workspace/draft/sequence/semantic identity matches the current board.

### Completion lifecycle

When the contiguous prefix reaches `teams * rounds`, or authoritative draft status/phase reports
completion, the engine exposes `draftCompleted` and `DRAFT_COMPLETE`, suppresses clock state, and closes both deterministic and model Draft Ω paths.
League-level draft discovery is refreshed immediately and then every five seconds while the
completed draft remains selected. Focus and reconnect also revalidate discovery. The UI renders
“Draft complete” rather than presenting `totalPicks + 1` as an on-clock pick. A failed discovery
query is visibly `DEGRADED` with a short retry cadence and is never rendered as observed no-current-draft.

## Verification boundary

Required before the authorized push:

- targeted red/green proof for every new behavior;
- all repository tests;
- typecheck;
- production bundle build;
- bundle inspection;
- client and repository secret scans;
- mutation probes;
- clean git diff review;
- independent whole-branch code review;
- effect-time remote base and branch revalidation;
- non-force push followed by remote SHA and diff verification.

Live Sleeper connectivity, real-browser fidelity, iOS backgrounding, and production deployment remain `INDETERMINATE` until a separately authorized deployment exists.

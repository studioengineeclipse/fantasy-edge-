# Fantasy Edge Draft-Day R1 Verification

## Authority and program boundary

- Authorized repository: `studioengineeclipse/fantasy-edge-`.
- Authorized branch: `release/draft-day-2026-08-29`.
- Immutable base: `db5d464eacaada5e3c1b137c02666028c5b5f1c9`.
- Recovery class: `COMPENSATABLE` by revert or branch deletion; public clones/caches cannot be recalled.
- Excluded effects: `main`, merge/PR, deployment, environment, database, Sites, Supabase, Notion, and external messages.
- Grok contribution: behavioral invariants from the supplied marker only; no Grok source-code claim.

This document records the candidate-tree proof available before the one authorized commit. It does
not claim that a dirty-tree receipt is exact-commit proof. The exact commit is validated again after
creation, and the remote SHA is verified after the non-force push without rewriting this historical
pre-commit record.

## Red-to-green evidence

The added regressions first reproduced these failures on the Claude base or the initial R1
implementation, then passed after the bounded fixes:

| Boundary | Reproduced failure | Verified postcondition |
|---|---|---|
| Pick grain | `[1,3]`, `[1,1]`, and out-of-range cold starts were accepted | Typed `DRAFT_PICK_INTEGRITY`; no derived board |
| Pick identity | Missing player, foreign draft, and duplicate-player picks were accepted | Typed integrity failure before state derivation |
| Pick content | Position/team corrections did not change pick identity | Consequential metadata participates in reconciliation and semantic identity |
| Authority identity | Fetched draft and picks could agree on a foreign identity | Authorized draft and league fence browser and server observations |
| Completion | Final pick exposed sentinel pick `total + 1` as active | `draftCompleted` / `DRAFT_COMPLETE`; no active clock or Ω |
| Draft discovery | Completed history became current | Only `drafting` / `pre_draft`; otherwise `null` |
| Discovery failure | Query failure could render as legitimate “No draft” | Visible `DEGRADED` recovery state with three-second retry |
| Authoritative completion | Status/phase completion did not force discovery refresh | `complete` / `DRAFT_COMPLETE` reopens discovery immediately |
| Slot authority | Mapping quality and conflicts were collapsed | Five visible evidence states; unresolved/conflicted clock claims withheld |
| Roster authority | Missing roster became `0`; multiple ownership claims disappeared | Missing stays `null`; multiple concrete claims become `AMBIGUOUS` / `CONFLICTED` |
| Identity | Server omitted browser workspace identity | One workspace-qualified semantic identity on both paths |
| Attempt order | Older empty/failing reads rewound state or health | Later-published attempt fences state, evidence, and health |
| Observer replacement | Retired observer could publish after an await | Generation fence rejects all retired publications |
| Confirmation | Compared only pick/player and could discard extensions | Full authoritative pick content, monotonic projection, newest evidence published |
| Confirmation validity | Malformed confirming reads escaped validation | Recovery remains `IN_DOUBT` on the last verified board |
| Confirmation ordering | Equivalent pick sets in different provider array order could block recovery | Validated picks are canonically ordered by `pick_no` before recovery comparison |
| Stale Ω | Prior semantic subject remained renderable | Answer visible only for exact current identity |
| Cold source failure | Appeared idle/no-draft and retried after one minute | Visible `DEGRADED` source list; three-second recovery cadence |

## Candidate-tree gate

Executed with `npm run validate` on 2026-08-30 before commit:

| Gate | Result |
|---|---|
| Workspace package build | PASS |
| Typecheck (4 projects) | PASS |
| Production Vite build | PASS |
| Tests | PASS — 282/282 |
| Bundle inspection | PASS — 8 artifacts |
| Client secret scan | PASS |
| Repository secret scan | PASS — 0 findings; 7/7 canaries |
| Mutation probes | PASS — 23/23 |

The generated receipt correctly identified the base commit plus a dirty working tree. It is an
execution receipt for the candidate content, not proof of a commit or remote branch.

## Review closure

Independent review found and closed the load-bearing boundaries in server/browser identity parity,
full-content and canonical-order confirmation, cross-observer publication fencing, null/ambiguous
roster authority, completion discovery and rendering, completed-board recommendation admission,
stale Ω visibility, cold-start degradation, discovery-query failure, pick player/draft/metadata
validity, and authorized draft/league identity. Every finding has a regression above. The final
review of the current diff reported no remaining load-bearing findings; its independent focused
replay passed 97/97 tests.

## Explicitly unproven

These gates remain `INDETERMINATE`, not passing:

- live Sleeper connectivity and real payload identity;
- rendered real-browser/mobile fidelity;
- iOS PWA suspend/background/resume behavior on a device;
- live OpenAI transport;
- any Vercel project, deployment, production URL, environment, rollback target, or production
  postcondition.

R1 authorizes no deployment, so local success cannot be promoted into production proof.

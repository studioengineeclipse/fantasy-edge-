# Fantasy Edge Primary Integrity V3 Verification

## Authority boundary

- User authorization: R3 approved before implementation.
- Repository: `studioengineeclipse/fantasy-edge-` (public).
- Immutable base: `bf9d23d4323c400166c1e71780d39061b8d97ba4`.
- Authorized branch: `post-draft/primary-integrity-v3-2026-08-30`.
- Authorized persistent effect: one non-force branch publication containing one atomic commit.
- Recovery: `COMPENSATABLE`; the branch can be reverted or deleted, but public clones and caches cannot be recalled.
- Excluded: `main`, merge, pull request, deployment, Vercel project creation/upload, environment or domain changes, Supabase, Sites, Notion, model-egress enablement, and external messages.

This is candidate-tree evidence, not deployment proof. The exact commit and remote branch must be
verified independently after the one authorized commit and non-force push.

## Retained improvements

| Boundary | Prior failure | Candidate postcondition |
|---|---|---|
| Vercel functions | Entry points exported plain functions rather than the selected Web Handler contract | Health, login, Sleeper proxy, and tRPC expose default `{ fetch }` handlers and execute against real `Request` objects |
| Draft grain | Gaps, duplicate pick numbers, and malformed cold starts could derive progress | Strict contiguous-prefix validation occurs before board or recommendation state |
| Draft geometry | Contradictory round/slot metadata and malformed team/round settings could bypass clock integrity | Positive-integer geometry plus round/slot validation fails closed |
| Draft type | Auction drafts inherited linear clock math | Only supported snake/linear reconstruction is admitted |
| Completion | Incomplete `status: complete` payloads and post-final sentinels could be represented as valid | Declared completion requires the full pick count; final boards close clock and Ω admission |
| Draft selection | Historical or competing active/upcoming drafts could be selected silently | Completed history is excluded and equal-authority candidates produce `CONFLICT` / `IN_DOUBT` |
| Roster identity | Co-owners were ignored and multiple claims could silently select one roster | Primary/co-owner claims are normalized; ambiguity remains unresolved |
| Season points | Sleeper `fpts_decimal` was dropped | Fractional season points are preserved without inventing missing precision |
| Analysis authority | Browser analysis leases defaulted independently of backend authority | Public, secret-free model policy flows from the server; disabled authority exposes no executable model list |
| Model claims | One model response could display as deterministic fallback while copy claimed autonomous 2⊗3⊗1 | `MODEL_ANSWERED` is explicitly “MODEL REVIEW”; 2⊗3⊗1 is reserved for real final-run consensus |
| Runtime copy | Queue and Ω copy claimed a continuing server runtime that does not exist | Copy states that the open browser page observes the draft |
| Logs | tRPC exception text could contain draft or league selectors | Logs retain only bounded procedure path and error code |
| PWA cache | A failed navigation response could replace the offline shell | Only successful navigation responses enter the shell cache |
| Build identity | Service-worker version used wall-clock time | Version derives from emitted content; identical builds are byte-identical |
| Release identity | Health could not identify its source revision | Health reports validated `VERCEL_GIT_COMMIT_SHA` or truthful `UNKNOWN` |
| Accessibility | Ω input/icon submit and several compact controls lacked sufficient names or target size | Rendered Ω controls have explicit accessible names; critical touch targets use 44px minimum sizing |

## Red-to-green evidence

Every behavioral production change was preceded by a regression that failed for the reproduced
reason. The focused cycles covered Web Handler shape, draft sequence/geometry/type/completion,
draft-selection conflict, co-owner and decimal normalization, public analysis policy, one-model
truthfulness, sanitized logging, failed-navigation caching, reproducible builds, health revision,
and rendered accessibility names.

The first expanded master run found two stale browser-observer fixtures. Both encoded impossible
snake geometry: one used linear slot order and one moved pick 1 to slot 2. The production invariant
was retained. Fixtures were corrected with literal valid snake order while preserving their
original completion and provider-correction assertions.

## Candidate-tree gate

Executed with `npm run validate` on 2026-09-01 before commit:

| Gate | Result |
|---|---|
| Workspace package build | PASS |
| Typecheck | PASS — 4 projects |
| Production Vite build | PASS — 1,765 modules |
| Tests | PASS — 309/309 |
| Bundle inspection | PASS — 8 artifacts |
| Client secret scan | PASS |
| Repository secret scan | PASS — 0 findings; 7/7 canaries |
| Mutation probes | PASS — 23/23 |

The generated local receipt correctly identifies the immutable base plus a dirty candidate tree.
It is not exact-commit or remote-branch proof. Those checks occur after commit creation.

## Explicitly unproven

The following remain `INDETERMINATE`:

- live Sleeper connectivity and real production payload identity;
- rendered end-to-end browser fidelity;
- iOS PWA suspend/background/resume behavior on a physical device;
- live OpenAI transport and any model consensus path;
- a Vercel project, deployment, production URL, configured environment, rollback target, or production postcondition.

R3 authorizes no deployment, so local or remote Git success must not be promoted into production proof.

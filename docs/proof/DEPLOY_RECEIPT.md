# B1μ Fantasy Edge Ω — Reconstruction & Deployment Receipt

Generated from the `B1MU_FANTASY_EDGE_TOTAL_CLONE_CAPSULE_20260827` recovery capsule.

This receipt separates three things that are easy to conflate. A green build is not a working
application, and "deployment READY" is not evidence that anything works.

---

## 1. Source integrity

The capsule's own `MASTER_MANIFEST.sha256` covers **1,102 files**. Full verification was executed
over the extracted capsule, not sampled:

```
sha256sum -c MASTER_MANIFEST.sha256   ->  PASS (0 mismatches)
```

The capsule is authentic and its claims about itself hold. Original private branch tips are
preserved in `capsule/GITHUB_BRANCH_TIPS.json`; the capsule's offline snapshot commits are
synthetic recovery commits and are not represented as original GitHub SHA identities.

---

## 2. The two defects that made the recovered site unrunnable

Both are fixed, and both fixes are guarded by a regression check rather than asserted.

### Defect 1 — the shipped "static website" could not run in any browser

`website/phase-a-static/assets/{api,bootstrap-loader,device-capsule}.js` were compiled by `tsc` and
never bundled, so they still contained:

```js
import { BootstrapStateSchema } from "@b1mu/contracts";
```

A browser cannot resolve a bare module specifier without an import map. The page loaded, module
resolution failed, and `#app` stayed empty. This is byte-identical to `apps/web/dist/` — the
artifact that was actually deployed.

**Fix:** the client is a real bundled Vite build. **Guard:** `scripts/check-bundle.mjs` fails on any
unresolvable static import in `web/dist`. This guard was validated against the defect itself — the
capsule's original broken `api.js` was dropped into a passing bundle and the check failed with
`unresolvable bare specifier "@b1mu/contracts"`.

### Defect 2 — the API the client called was never mounted

`apps/edge/src/index.ts` routed only `GET /api/health`. `bootstrapRoute` existed but was never
referenced, and there was no `/api/auth/*` route at all. Only `apps/local-runtime/app.mjs` wired
bootstrap and auth, and it was not part of the deploy target. So `/api/bootstrap` returned 404 and
sign-in returned 404.

**Fix:** every procedure the UI calls is mounted and reachable — `dashboard`, `intelligence`,
`preferences`, `liveDraft`, `refreshDraft`, `refresh`, `sync`, `askOmega`, `askDraftOmega`,
`auth.me`, `auth.logout` — plus `/api/health`, `/api/auth/login` and the Sleeper proxy.
**Guard:** the API suite asserts each one authenticates, and that unauthenticated calls are refused.

---

## 3. Executed gates

All run in this environment, on this commit.

| Gate | Result |
|---|---|
| Workspace package build | **PASS** |
| Typecheck (4 projects) | **PASS** |
| Production build | **PASS** |
| Automated tests | **PASS — 237/237** |
| Bundle check (defect 1 regression) | **PASS** |
| Client secret scan (`web/dist`) | **PASS** |
| Repository secret scan (`git ls-files`) | **PASS** |
| Mutation probes | **PASS — 23/23 invariants enforced** |

The workspace-package gate exists because the first CI run found the gates were **not reproducible
from a clean checkout**. `@b1mu/contracts`, `/sleeper` and `/state` publish from `dist/`, which is
gitignored, and nothing built them — so every green local run had been leaning on a `dist/` left
behind by an earlier manual build. On a fresh clone the typecheck could not resolve
`@b1mu/contracts` and three test files failed to load, taking six tests with them. That is precisely
the class of defect a commit-bound CI gate exists to catch, and it was caught on its first run. The
fix is verified the only way it can be: by running `npm ci && npm run validate` in a fresh clone of
the exact SHA.

The exact counts, the gate verdicts and the **ProgramIdentity** of the tree they ran against —
commit, tree, branch, whether the working tree was clean, Node and npm versions, and the
`package-lock.json` SHA-256 — are written to `docs/proof/DEPLOY_RECEIPT.json` on every run. That file
is **generated, not tracked**: a receipt committed alongside the code it describes is a claim about a
tree that no longer exists by the time anyone reads it. `.github/workflows/verify.yml` runs the same
`npm ci && npm run validate` on each pushed commit and uploads the receipt as an artifact with
`if: always()`, so a failing run's receipt — the more useful one — is kept too. **That job's check
result is the only verification evidence bound to a specific commit by something other than our own
assertion.**

The two secret scans answer different questions. The client scan asks whether a server-only secret
reached the browser bundle. The repository scan asks whether a real credential VALUE exists anywhere
in tracked source, docs, config or workflows — a credential can be absent from `web/dist` and still
be committed in a README or a proof artifact, and once pushed it is public regardless. Its entropy
heuristic never fires alone: a finding needs a recognized credential shape, or high entropy assigned
to a secret-shaped name, with Git SHAs, SHA-256 digests, `sha512-…` integrity hashes and `${VAR}`
references excluded first. Seven canaries run before every scan — synthetic secrets that MUST be
detected, legitimate hashes that MUST NOT be — and a scanner that disagrees with its own canaries
fails the gate, because a scanner that cannot show it still works proves nothing.

Of the tests, **48 are the recovered engine suites running byte-identical to the capsule**,
after the single documented `node:crypto` → `@b1mu/hash` import swap. That swap is what lets the
deterministic draft engine run in a browser, and it is guarded by an equivalence suite proving the
new synchronous SHA-256 matches `node:crypto.createHash('sha256')` across canonical-JSON shapes,
multibyte UTF-8, and the 55/56/64-byte block-padding boundaries.

The mutation probes deliberately break one invariant each and assert something rejects it: forged
session signature, prefs-cookie replay into the session slot, unfiltered player universe, path
traversal, fabricated win probability, semantic-hash insensitivity, stubbed SHA-256, malformed
provider payloads, oversized preference identifiers, a failed source presented as an observed empty
dataset, a dependency-blocked REQUIRED source rolling up complete, evidence-fingerprint drift from
wall-clock alone, an API key treated as egress authority, manual authority granting autonomous
egress, a widened egress envelope keeping a prior approval, private identifiers in the outbound
envelope, a private cache loading before workspace identity is known, a workspace change rendering
the previous workspace, the draft queue surviving logout, a refused device write reported as
persisted, the superseded `private_state` store orphaned on upgrade, a UTF-16 length check standing
in for a byte cap, and a secret scanner that no longer agrees with its own canaries.

---

## 4. NOT proven here

These are recorded as `INDETERMINATE`, never as passes.

| Gate | Why |
|---|---|
| Live Sleeper connectivity | The build network refuses `api.sleeper.app` (agent proxy answers `403` to CONNECT). Every Sleeper behavior is tested through injected fetch doubles, exactly as the capsule's own tests are. **No live payload is fabricated.** Resolves only from the deployed function. |
| Real-browser fidelity | No browser executor here. The eight NAV surfaces are verified **structurally** — `nav-contract.test.mjs` proves the `RouteName` union has exactly the recovered eight members, that `NAV` renders each once in order, that the two lists cannot drift apart, that a `?route=` value is validated against `NAV` rather than trusted, that `Draft` reaches `LiveDraftOmega` and every other route reaches `RoutePanel`, and that both layouts enumerate `NAV`. That is a contract, **not** a rendering claim; whether they paint correctly in a real browser is unobserved. |
| iOS PWA backgrounding | Suspend/resume is covered by observer unit tests, not by a real device. |
| OpenAI transport contract | No key is configured. The deterministic path is proven; the model transport is exercised only against a stub. |

This mirrors the capsule's own `phase-a-foundation.md`, which refused to tag a release
production-proven while external gates were unobserved.

---

## 5. Deliberate v1 trade-offs

**No database.** The recovered app persisted Sleeper payloads to Postgres. This deployment has no
database, so:

- **Preferences** (Sleeper username, resolved `user_id`, season, league) live in a signed
  `b1mu_prefs` cookie.
- **The dashboard projection, sync receipts, League Ω answers, per-draft Ω answers and the draft
  queue** live in device-local IndexedDB under `private:{sleeperUserId}/{leagueId}/…`, with bounded
  retention. They are written and restored on load; a refused write surfaces as
  `DEVICE_CACHE_UNAVAILABLE` in the UI instead of being swallowed.

All three are **per-device, not cross-device durable.** Signing in on a second device starts with an
unconfigured workspace. The UI states this rather than implying a server remembered it. If
cross-device persistence is wanted, "no database" is the decision that changes.

`RuntimeStore` (the capsule's SQLite store) stays local-only. `node:sqlite` does exist in Node 22+;
the reason it is not a hosting backend is that function-local filesystem state is not
cross-invocation authority.

**Live Draft Ω transport changed.** The recovered design is a long-lived in-process poller with SSE
fan-out, and its own ops doc says it needs an always-on process. Serverless functions provide no
such process, and cross-invocation rooms/state would need infrastructure outside function memory.
So the deterministic engine now runs **in the browser**, polling the authenticated Sleeper proxy at
the cadence `pollIntervalForDraft()` already prescribes. The SSE runtime modules and their tests are
**kept and still tested** — they remain the correct design for an always-on host. **SSE is not the
deployed transport.**

Two consequences were handled rather than absorbed silently:

- **Identity is content, not history.** `stateVersion` counts the observations one runtime made, so
  a phone that watched a whole draft and a phone that just reloaded legitimately disagree on it
  while describing identical Sleeper facts. A test demonstrates this empirically (`stateVersion` 2
  vs 1, identical `semanticHash`). Everything that must survive a reload is keyed on
  `draftId + sequence + semanticHash`.
- **Autonomous Ω was preserved.** The recovered server ran deeper analysis automatically via
  `onMaterialChange`. The browser observer reproduces that gate under a single-flight guard, so
  moving the engine did not quietly downgrade Ω to manual-only.

---

## 6. Security boundary

- Access is a recovery-token gate ported from the capsule's `LocalAuthService`: constant-time token
  comparison, HMAC-signed payload, expiry, tamper rejection, `HttpOnly` + `SameSite=Strict` +
  `Secure`.
- Session and prefs cookies are **domain-separated by purpose** (`session:v1` / `prefs:v1`), so a
  validly signed prefs blob cannot be replayed as a session under the shared secret.
- **Missing secrets never mean "allow."** A deployment without credentials renders an explicit
  SETUP REQUIRED screen naming the variables it wants, and refuses every authenticated route.
- `/api/sleeper/*` is **authenticated**. Left open it would let anyone spend the app's Sleeper
  rate-limit budget through this infrastructure.
- The proxy is allowlisted to documented read-only paths, and the player universe **requires** a
  validated `position` filter: Sleeper's full map is ~5 MB against a ~4.5 MB platform response cap,
  so an unfiltered fetch is a guaranteed failure, not a slow one.
- API responses are `no-store` with **no shared-CDN cache headers**. These responses vary by
  session, and shared caching would require proving auth runs before cache lookup. Optimizing that
  later must come with a regression test: authenticated → 200, same URL unauthenticated → **must**
  401, and the 200 never cached.
- The service worker **never** caches any `/api/` path, and is version-stamped per build so a new
  deployment replaces the old shell instead of stranding clients on it.
- Logout clears the session cookie, the prefs cookie, and **every** private IndexedDB record for the
  workspace — dashboard, sync receipts, Ω answers and the draft queue included. The clear reports its
  own outcome; if the browser refuses, the operator is told rather than being left to assume the
  device is clean. The public player cache survives deliberately — it is not operator-specific.
- Private records are read only after the workspace identity is resolved from `auth.me` **and**
  preferences, and a cached projection carries the workspace that produced it, so a league or account
  switch cannot briefly render the previous workspace.

---

## 7. Deployment gates

Vercel applies environment-variable changes only to **new** deployments, so this cannot be one step,
and the first live URL is **not** the working private application.

| Gate | Proves | Status |
|---|---|---|
| **A** — first deploy | Build green, `/api/health` 200, shell renders SETUP REQUIRED | see `DEPLOY_RECEIPT.json` |
| **B** — after secrets + redeploy | Login succeeds, authenticated dashboard returns validated state, **live Sleeper reached from the deployment's network**, draft polling endpoints | pending operator action |
| **C** — after `OPENAI_API_KEY` + redeploy | Live model answers for `askOmega` and `askDraftOmega` | pending operator action |

Each gate records environment, deployment ID/URL and exact commit SHA.

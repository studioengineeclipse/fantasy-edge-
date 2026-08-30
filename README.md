# B1μ Fantasy Edge Ω

A private Sleeper fantasy-football intelligence workspace, reconstructed from the
`B1MU_FANTASY_EDGE_TOTAL_CLONE_CAPSULE_20260827` recovery capsule and rebuilt to actually deploy.

Its governing rule, inherited from the capsule's B1μ-DQAS ΩΣ13 doctrine: **an assumption is never
silently promoted to a fact.** Nothing here fabricates a projection, a player value, an ADP, an
injury or a win probability. Evidence is labeled, missing evidence is named, and unproven things are
marked indeterminate rather than passed.

## What it does

Eight surfaces over live Sleeper state — Ω Home, Edge, Matchup, Players, **Draft**, Waivers, Trades,
Ask Ω — with a deterministic Live Draft Ω engine that runs in the browser, and an Ask Ω layer that
degrades to observed-evidence-only when no model key is configured.

### Draft-Day R1 integrity

The Draft surface treats Sleeper picks as one authoritative row per `pick_no`. A usable board must be
the complete contiguous prefix `1..n` within the league's declared draft size. Gaps, duplicate pick
numbers or players, out-of-range picks, missing player identity, foreign draft identity, history
regression, or contradictory reuse of a pick put the board in `IN_DOUBT`; a malformed cold start
exposes no board and cannot produce a recommendation.

Current-draft discovery selects only `drafting` or `pre_draft` drafts. Completed drafts remain
history, and a board that reaches its declared final pick reopens discovery until Sleeper moves the
workspace to an upcoming draft or reports no current draft. Completed boards cannot trigger or
answer Draft Ω.

User draft position is evidence-qualified as `UNKNOWN`, `MAPPING_OBSERVED`, `PROVISIONAL`,
`CORROBORATED`, or `CONFLICTED`. Clock distance and roster-need claims are withheld when the user
roster/slot cannot be resolved. Browser and server bind every analysis to the same
workspace + draft + pick sequence + semantic hash, so a late observation or stale Ω response cannot
overwrite a newer subject.

## Layout

```
packages/contracts   hand-written schema validators, zero dependencies
packages/sleeper     read-only Sleeper client
packages/state       SHA-256 checksummed snapshot + delta league state engine
packages/hash        synchronous SHA-256, proven equivalent to node:crypto
packages/engine      recovered deterministic draft + intelligence engine
api/                 serverless functions: health, auth, tRPC router, Sleeper proxy
web/                 Vite + React client
scripts/             typecheck, bundle check, secret scan, mutation probes, validator
capsule/             provenance from the source capsule
docs/proof/          verification receipt
```

## Verify

```bash
npm install
npm run validate      # workspace packages -> typecheck -> web build -> tests -> bundle check
                      #   -> client secret scan -> repository secret scan -> mutation probes
```

Writes `docs/proof/DEPLOY_RECEIPT.json` — the gate verdicts plus the ProgramIdentity of the tree they
ran against (commit, tree, clean/dirty, Node, npm, lockfile SHA-256). It is **generated, not
tracked**: a receipt committed next to the code it describes documents a tree that no longer exists.
`.github/workflows/verify.yml` runs the same command on every pushed commit and keeps the receipt as
an artifact, so the check result is the exact-commit execution record.

Read `docs/proof/DEPLOY_RECEIPT.md` for what is proven and what is explicitly not.

## Configure

The app fails closed. Without credentials it renders SETUP REQUIRED and refuses every authenticated
route — missing secrets never mean "allow".

| Variable | Required | Purpose |
|---|---|---|
| `B1MU_ACCESS_TOKEN` | yes | Recovery token for sign-in (≥ 20 chars) |
| `B1MU_SESSION_SECRET` | yes | HMAC key for session and prefs cookies (≥ 32 chars) |
| `OPENAI_API_KEY` | no | Enables the Ask Ω model layers; deterministic-only without it |

Set these in the hosting project, then **redeploy** — environment changes apply only to new
deployments.

## Known v1 trade-offs

- **No database.** Preferences live in a signed cookie. The dashboard projection, sync receipts,
  League Ω answers and the draft queue live in device-local IndexedDB, keyed by
  `{immutable Sleeper user id}/{league}` with bounded retention. All are **per-device, not
  cross-device durable**, and a browser that refuses to store them says so
  (`DEVICE_CACHE_UNAVAILABLE`) rather than letting the app imply it persisted anything.
- **Live Draft Ω uses browser polling, not the recovered server SSE runtime,** which requires an
  always-on process. Those modules are kept and still tested as the always-on migration target.

Both are explained in full in `docs/proof/DEPLOY_RECEIPT.md`.

## Sleeper boundary

Sleeper is read-only and server-proxied. This workspace never writes to Sleeper, never asks for a
Sleeper password, and never calls Sleeper from the browser directly. Drafting and roster moves
happen in Sleeper itself.

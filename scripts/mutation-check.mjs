// Mutation probes, in the spirit of the capsule's scripts/mutation-check.mjs.
//
// A passing test suite proves the tests run; it does not prove they would
// notice if a guarantee were removed. Each probe here deliberately breaks one
// invariant and asserts that something rejects it. A probe that "passes" by
// being silently accepted is a failure.

import assert from 'node:assert/strict';

import { createDraftState } from '../packages/engine/server/fantasy/live-draft-core.mjs';
import { projectLeagueIntelligence } from '../packages/engine/server/fantasy/league-intelligence-core.mjs';
import { buildLeagueIntelligenceContext } from '../packages/engine/server/fantasy/sleeper-normalize.mjs';
import { MAX_UPSTREAM_BYTES, resolveSleeperTarget } from '../api/_lib/sleeper-allowlist.mjs';
import { handleSleeperProxy } from '../api/_lib/sleeper-proxy.mjs';
import { CANARIES, failingCanaries } from './repo-secret-scan.mjs';
import { createPrefsCookie, readPrefs, readSession, createSessionCookie } from '../api/_lib/session.mjs';
import { sha256Hex } from '../packages/hash/src/sha256.mjs';
import { evidenceFingerprint as engineFingerprint, observeSource, REQUIREMENT, rollupEvidence } from '../packages/engine/server/fantasy/source-evidence.mjs';
import { AI_EGRESS_POLICY, egressPolicyHash, minimizeLeagueEnvelope, resolveEgressAuthority } from '../api/_lib/egress.mjs';
import { DEVICE_CACHE_UNAVAILABLE, createMemoryDeviceStore, migrateDeviceDatabase } from '../web/src/lib/device-store.mjs';
import { admitsCachedProjection, resolveWorkspaceIdentity } from '../web/src/lib/workspace-identity.mjs';

const SECRET = 'a-session-secret-that-is-long-enough-for-hmac';
const WS = { sleeperUserId: 'u-1', leagueId: 'L1' };
const probes = [];

async function probe(name, fn) {
  try {
    await fn();
    probes.push({ name, detected: true });
  } catch (error) {
    probes.push({ name, detected: false, reason: error.message });
  }
}

// 1. A forged session signature must not authenticate.
await probe('forged session signature is rejected', () => {
  const raw = createSessionCookie(SECRET).split(';')[0].split('=')[1];
  const payload = raw.slice(0, raw.lastIndexOf('.'));
  assert.equal(readSession(SECRET, `b1mu_session=${payload}.forged-signature`), null);
});

// 2. A prefs cookie must not be replayable as a session.
await probe('prefs cookie cannot be replayed into the session slot', () => {
  const prefs = createPrefsCookie(SECRET, { season: '2026' }).split(';')[0].split('=')[1];
  assert.equal(readSession(SECRET, `b1mu_session=${prefs}`), null);
});

// 3. The unfiltered player universe must be refused.
await probe('unfiltered player universe request is refused', () => {
  assert.equal(resolveSleeperTarget('/players/nfl', new URLSearchParams()).ok, false);
});

// 4. Path traversal through the proxy must be refused.
await probe('path traversal is refused by the allowlist', () => {
  assert.equal(resolveSleeperTarget('/league/1/../../admin').ok, false);
});

// 5. A win probability must never appear from observed score state alone.
await probe('win probability is never fabricated from observed scores', () => {
  const projection = projectLeagueIntelligence(buildLeagueIntelligenceContext({
    sleeperUserId: 'u1',
    rosters: [{ roster_id: 1, owner_id: 'u1', players: ['a'], starters: ['a'], settings: {} },
              { roster_id: 2, owner_id: 'u2', players: ['b'], starters: ['b'], settings: {} }],
    matchups: [{ roster_id: 1, matchup_id: 1, points: 120 }, { roster_id: 2, matchup_id: 1, points: 60 }],
  }));
  assert.equal(projection.matchup.winProbability, null);
  assert.equal(projection.edge.recommendation, null);
});

// 6. The draft engine's semantic hash must change when content changes.
await probe('semantic hash responds to a changed board', () => {
  const draft = {
    draft_id: 'd1', league_id: 'L1', season: '2026', type: 'snake', status: 'drafting',
    settings: { teams: 2, rounds: 2, slots_rb: 1 }, draft_order: { u1: 1 }, slot_to_roster_id: { 1: 1, 2: 2 },
  };
  const playerMap = { 1: { player_id: '1', full_name: 'X', position: 'RB', search_rank: 1, status: 'active' } };
  const empty = createDraftState({ draft, picks: [], playerMap, sleeperUserId: 'u1', previousState: null });
  const withPick = createDraftState({
    draft,
    picks: [{ draft_id: 'd1', pick_no: 1, round: 1, draft_slot: 1, roster_id: 1, player_id: '1', metadata: { position: 'RB' } }],
    playerMap, sleeperUserId: 'u1', previousState: null,
  });
  assert.notEqual(empty.semanticHash, withPick.semanticHash);
});

// 7. The synchronous SHA-256 must not be a stub.
await probe('sha256 produces the FIPS known-answer digest', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'));
});

// 8. Malformed provider data must drop fields, not invent them.
await probe('malformed roster payloads are dropped rather than defaulted', () => {
  const context = buildLeagueIntelligenceContext({ sleeperUserId: 'u1', rosters: [{ owner_id: 'u1' }, null, 'x'] });
  assert.equal(context.rosterSnapshots.length, 0);
});

// 9. Oversized preference fields must be refused, not truncated into a
//    different (possibly real) Sleeper account.
await probe('oversized preference identifiers are refused, not truncated', () => {
  assert.throws(() => createPrefsCookie(SECRET, { sleeperUsername: 'x'.repeat(200) }), /too large/);
  assert.equal(readPrefs(SECRET, `b1mu_prefs=${'x'.repeat(4000)}`), null);
});

// 10. A failed source must never be indistinguishable from an observed-empty one.
await probe('a failed source is not an observed empty dataset', async () => {
  const failed = await observeSource('matchups', async () => { throw new Error('down'); });
  assert.equal(failed.data, null);
  assert.notDeepEqual(failed.data, []);
  assert.notEqual(failed.status, 'OBSERVED');
});

// 11. A required source blocked by a failed dependency cannot roll up complete.
await probe('a dependency-blocked REQUIRED source cannot report complete', () => {
  const rollup = rollupEvidence(
    [{ name: 'nflWeek', requirement: REQUIREMENT.REQUIRED }, { name: 'matchups', requirement: REQUIREMENT.REQUIRED }],
    [
      { name: 'nflWeek', status: 'UNAVAILABLE', data: null, reasonCode: 'INVALID_PAYLOAD', blockedBy: null },
      { name: 'matchups', status: 'NOT_ATTEMPTED', data: null, reasonCode: 'DEPENDENCY_UNAVAILABLE', blockedBy: 'nflWeek' },
    ],
  );
  assert.equal(rollup.complete, false);
  assert.notEqual(rollup.status, 'OBSERVED');
});

// 12. Wall-clock drift must not perturb the evidence fingerprint, or autonomous
//     Omega dedup collapses and the draft churns model calls every poll.
await probe('evidence fingerprint ignores wall-clock drift but tracks status', () => {
  const base = [{ name: 'picks', status: 'OBSERVED', origin: 'UPSTREAM', contentHash: 'abc', observedAt: '2026-08-29T10:00:00Z' }];
  const later = [{ name: 'picks', status: 'OBSERVED', origin: 'UPSTREAM', contentHash: 'abc', observedAt: '2026-08-29T10:00:11Z' }];
  const gone = [{ name: 'picks', status: 'UNAVAILABLE', origin: 'UPSTREAM', contentHash: null }];
  assert.equal(engineFingerprint(base), engineFingerprint(later));
  assert.notEqual(engineFingerprint(base), engineFingerprint(gone));
});

// 13. A model key must never by itself authorize transmission.
await probe('an API key alone does not authorize model egress', () => {
  const authority = resolveEgressAuthority({ openaiApiKey: 'sk-anything', egressEnabled: false });
  assert.equal(authority.allowManual, false);
  assert.equal(authority.allowAutonomous, false);
});

// 14. Autonomous transmission needs its own grant, never the manual one.
await probe('manual egress authority does not grant autonomous egress', () => {
  const authority = resolveEgressAuthority({ openaiApiKey: 'sk', egressEnabled: true, autonomousEgressEnabled: false });
  assert.equal(authority.allowManual, true);
  assert.equal(authority.allowAutonomous, false);
});

// 15. Widening the outbound envelope must invalidate a prior approval.
await probe('a changed egress envelope invalidates the approved policy hash', () => {
  const widened = egressPolicyHash({ ...AI_EGRESS_POLICY, league: [...AI_EGRESS_POLICY.league, 'rosterPlayerIds'] });
  assert.notEqual(widened, egressPolicyHash());
  const stale = resolveEgressAuthority({
    openaiApiKey: 'sk', egressEnabled: true, approvedPolicyHash: widened,
  });
  assert.equal(stale.allowManual, false, 'a stale approval must fail closed');
});

// 16. The minimized envelope must not carry raw roster/transaction identity.
await probe('the league egress envelope omits private identifiers', () => {
  const envelope = minimizeLeagueEnvelope({
    matchup: { myRosterId: 1, opponentRosterId: 2, myPoints: 10, opponentPoints: 9, scoreDifferential: 1 },
    players: { myRosterId: 1, rosters: [{ rosterId: 1, playerIds: ['SECRET_PLAYER'], starterIds: [], playerCount: 1, starterCount: 0 }] },
    waivers: { market: null, recentTransactions: [{ transactionId: 'SECRET_TXN' }] },
    trades: { recentTrades: [] },
    edge: { signals: [] },
  });
  const serialized = JSON.stringify(envelope);
  assert.ok(!serialized.includes('SECRET_PLAYER'));
  assert.ok(!serialized.includes('SECRET_TXN'));
});

// 17. A session is not an identity. Loading private state on `auth.me` alone,
//     before preferences say which Sleeper account and league this is, is what
//     let the previous workspace's dashboard appear on screen.
await probe('a private cache cannot load before workspace identity is known', () => {
  const pending = resolveWorkspaceIdentity({ user: { id: 'op' }, prefs: undefined, prefsLoading: true });
  assert.equal(pending.status, 'PENDING');
  assert.equal(admitsCachedProjection(pending, { workspace: WS }), false);
});

// 18. A capsule held in memory across a workspace change must be suppressed.
await probe('a workspace change cannot render the previous workspace cache', () => {
  const identity = resolveWorkspaceIdentity({
    user: { id: 'op' }, prefs: { sleeperUserId: 'u-1', leagueId: 'L2' }, prefsLoading: false,
  });
  assert.equal(admitsCachedProjection(identity, { workspace: WS }), false, 'League L1 must not render under L2');
  assert.equal(admitsCachedProjection(identity, { workspace: { sleeperUserId: 'u-1', leagueId: 'L2' } }), true);
});

// 19. The draft queue is a shortlist of targeted players. It lived in
//     localStorage, outside every clear path, and survived logout.
await probe('logout removes the private draft queue', async () => {
  const store = createMemoryDeviceStore();
  await store.writeQueue(WS, 'd1', ['4034', '6794']);
  assert.deepEqual(await store.readQueue(WS, 'd1'), ['4034', '6794']);
  await store.clearAllPrivate();
  assert.deepEqual(await store.readQueue(WS, 'd1'), []);
});

// 20. A refused write must never be reported as persisted.
await probe('a refused device write is reported, not silently treated as persisted', async () => {
  const broken = createMemoryDeviceStore({
    backend: {
      read: async () => { throw new Error('unavailable'); },
      write: async () => { throw new Error('unavailable'); },
      clear: async () => { throw new Error('unavailable'); },
    },
  });
  const written = await broken.writeProjection(WS, { league: 'A' });
  assert.equal(written.ok, false);
  assert.equal(written.reason, DEVICE_CACHE_UNAVAILABLE);
});

// 21. The superseded v1 `private_state` store must be deleted on upgrade, or
//     private records outlive every clear path the app still knows about.
await probe('the legacy private object store is deleted rather than orphaned', () => {
  const present = new Set(['private_state', 'public_players']);
  const deleted = [];
  migrateDeviceDatabase({
    objectStoreNames: { contains: (name) => present.has(name) },
    deleteObjectStore: (name) => { deleted.push(name); present.delete(name); },
    createObjectStore: (name) => present.add(name),
  }, 'device_records');
  assert.ok(deleted.includes('private_state'), 'an orphaned private store is a leak');
});

// 22. The proxy cap is a BYTE cap. Measuring String.length counts UTF-16 code
//     units, so a body under the cap by .length can be far over it in bytes —
//     Sleeper payloads carry non-ASCII player names.
await probe('the proxy size guard measures UTF-8 bytes, not UTF-16 code units', async () => {
  const body = '中'.repeat(1_400_000);
  assert.ok(body.length < MAX_UPSTREAM_BYTES, 'under the cap by code units');
  assert.ok(new TextEncoder().encode(body).byteLength > MAX_UPSTREAM_BYTES, 'over it by bytes');
  const response = await handleSleeperProxy({
    request: new Request('https://example.test/api/sleeper/draft/1/picks'),
    pathname: '/draft/1/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'operator' } }),
    fetchFn: async () => new Response(body),
  });
  assert.equal(response.status, 502, 'an oversize payload must be refused, not forwarded');
});

// 23. The scanner that guards against committed credentials must itself be
//     provably working: a synthetic secret detected, a real hash left alone.
//     Verified against the scanner's own shipped canaries rather than a fresh
//     synthetic secret: a second file carrying a fake credential is a second
//     place a real one could hide.
await probe('the repo secret scanner detects a leak without flagging legitimate hashes', () => {
  assert.deepEqual(failingCanaries(), [], 'the scanner must agree with its own canaries');
  assert.ok(CANARIES.some((canary) => canary.mustDetect), 'at least one canary must be a real leak');
  assert.ok(CANARIES.some((canary) => !canary.mustDetect), 'and at least one a legitimate hash');
});

const undetected = probes.filter((entry) => !entry.detected);
for (const entry of probes) {
  console.log(`${entry.detected ? 'DETECTED' : 'UNDETECTED'}  ${entry.name}${entry.reason ? ` — ${entry.reason}` : ''}`);
}

if (undetected.length) {
  console.error(`\nMutation check FAILED: ${undetected.length}/${probes.length} invariants were not enforced`);
  process.exit(1);
}
console.log(`\nMutation check PASS: ${probes.length}/${probes.length} invariants enforced`);

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PREFS_COOKIE, SESSION_COOKIE,
  clearPrefsCookie, clearSessionCookie,
  createPrefsCookie, createSessionCookie,
  constantTimeEqual, readPrefs, readSession,
} from './session.mjs';
import { readConfig } from './config.mjs';
import { resolveSleeperTarget } from './sleeper-allowlist.mjs';
import { handleSleeperProxy } from './sleeper-proxy.mjs';

const SECRET = 'a-session-secret-that-is-long-enough-for-hmac';
const cookieValue = (setCookie) => setCookie.split(';')[0];

// ------------------------------------------------------------------ session

test('a freshly issued session cookie verifies', () => {
  const session = readSession(SECRET, cookieValue(createSessionCookie(SECRET)));
  assert.deepEqual(session, { user: { id: 'local-operator' } });
});

test('session cookies are HttpOnly, SameSite=Strict and Secure in production', () => {
  const cookie = createSessionCookie(SECRET);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);
  assert.doesNotMatch(createSessionCookie(SECRET, { secure: false }), /Secure/);
});

test('a tampered session payload or signature is rejected', () => {
  const raw = cookieValue(createSessionCookie(SECRET)).slice(`${SESSION_COOKIE}=`.length);
  const [payload, signature] = [raw.slice(0, raw.lastIndexOf('.')), raw.slice(raw.lastIndexOf('.') + 1)];

  // forged payload, original signature
  const forged = Buffer.from(JSON.stringify({ userId: 'local-operator', exp: 99_999_999_999 })).toString('base64url');
  assert.equal(readSession(SECRET, `${SESSION_COOKIE}=${forged}.${signature}`), null);
  // original payload, mutated signature
  const flipped = signature.slice(0, -1) + (signature.at(-1) === 'A' ? 'B' : 'A');
  assert.equal(readSession(SECRET, `${SESSION_COOKIE}=${payload}.${flipped}`), null);
  // wrong secret entirely
  assert.equal(readSession('another-secret-that-is-also-long-enough-x', cookieValue(createSessionCookie(SECRET))), null);
  // structurally broken values
  for (const bad of ['', `${SESSION_COOKIE}=`, `${SESSION_COOKIE}=nodot`, `${SESSION_COOKIE}=.sig`]) {
    assert.equal(readSession(SECRET, bad), null, bad);
  }
});

test('an expired session is rejected', () => {
  const past = () => new Date(Date.now() - 90_000_000);
  const cookie = cookieValue(createSessionCookie(SECRET, { now: past }));
  assert.equal(readSession(SECRET, cookie), null);
});

test('a missing secret can never yield a session', () => {
  assert.equal(readSession('', cookieValue(createSessionCookie(SECRET))), null);
  assert.equal(readPrefs('', cookieValue(createPrefsCookie(SECRET, { season: '2026' }))), null);
});

// ------------------------------------------------------- cookie separation

test('prefs and session cookies are not interchangeable', () => {
  const sessionRaw = cookieValue(createSessionCookie(SECRET)).slice(`${SESSION_COOKIE}=`.length);
  const prefsRaw = cookieValue(createPrefsCookie(SECRET, { season: '2026' })).slice(`${PREFS_COOKIE}=`.length);

  // A validly signed prefs blob replayed into the session slot must not
  // authenticate, and vice versa. Domain separation by purpose is what makes
  // this hold under a single shared secret.
  assert.equal(readSession(SECRET, `${SESSION_COOKIE}=${prefsRaw}`), null);
  assert.equal(readPrefs(SECRET, `${PREFS_COOKIE}=${sessionRaw}`), null);
});

test('prefs carry only non-secret configuration and reject junk', () => {
  const cookie = cookieValue(createPrefsCookie(SECRET, {
    sleeperUsername: 'terellWTF', sleeperUserId: '123', season: '2026', leagueId: '456',
  }));
  assert.deepEqual(readPrefs(SECRET, cookie), {
    sleeperUsername: 'terellWTF', sleeperUserId: '123', season: '2026', leagueId: '456',
  });
  // A malformed season is dropped, not coerced into something plausible.
  const bad = cookieValue(createPrefsCookie(SECRET, { season: 'not-a-year', sleeperUsername: 5 }));
  const parsed = readPrefs(SECRET, bad);
  assert.equal(parsed.season, null);
  assert.equal(parsed.sleeperUsername, null);
});

test('oversized prefs are refused rather than silently truncated', () => {
  assert.throws(
    () => createPrefsCookie(SECRET, { sleeperUsername: 'x'.repeat(5000) }),
    /too large/,
  );
  assert.equal(readPrefs(SECRET, `${PREFS_COOKIE}=${'x'.repeat(4000)}`), null);
});

test('logout clears both cookies', () => {
  for (const cookie of [clearSessionCookie(), clearPrefsCookie()]) {
    assert.match(cookie, /Max-Age=0/);
    assert.match(cookie, /HttpOnly/);
  }
});

test('constant-time comparison still compares correctly', () => {
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  // Differing lengths must not throw — digests normalize the width.
  assert.equal(constantTimeEqual('short', 'a-much-longer-value'), false);
});

// ------------------------------------------------------------------- config

test('missing or too-short secrets report setup required, never allow', () => {
  assert.deepEqual(readConfig({}).missing, ['B1MU_ACCESS_TOKEN', 'B1MU_SESSION_SECRET']);
  assert.equal(readConfig({}).setupRequired, true);
  assert.equal(readConfig({ B1MU_ACCESS_TOKEN: 'short', B1MU_SESSION_SECRET: 'short' }).setupRequired, true);
  const ok = readConfig({ B1MU_ACCESS_TOKEN: 'x'.repeat(20), B1MU_SESSION_SECRET: 'y'.repeat(32) });
  assert.equal(ok.setupRequired, false);
  assert.deepEqual(ok.missing, []);
});

// ---------------------------------------------------------------- allowlist

test('the player universe requires a validated position filter', () => {
  const unfiltered = resolveSleeperTarget('/players/nfl', new URLSearchParams());
  assert.equal(unfiltered.ok, false);
  assert.equal(unfiltered.code, 'PLAYER_FILTER_REQUIRED');

  assert.equal(resolveSleeperTarget('/players/nfl', new URLSearchParams('position=K')).ok, false);
  const filtered = resolveSleeperTarget('/players/nfl', new URLSearchParams('position=rb'));
  assert.equal(filtered.ok, true);
  assert.equal(filtered.url, 'https://api.sleeper.app/v1/players/nfl?position=RB&active=true');
});

test('allowlisted read paths resolve and everything else is refused', () => {
  for (const path of [
    '/user/terellwtf', '/user/123/leagues/nfl/2026', '/user/123/drafts/nfl/2026',
    '/league/456', '/league/456/rosters', '/league/456/users',
    '/league/456/matchups/3', '/league/456/transactions/3', '/league/456/traded_picks',
    '/league/456/drafts', '/draft/789', '/draft/789/picks', '/draft/789/traded_picks',
    '/state/nfl',
  ]) {
    assert.equal(resolveSleeperTarget(path).ok, true, path);
  }

  for (const path of [
    '/league/456/rosters/../../secret', '/../etc/passwd', '//evil.example.com/x',
    '/user/123/leagues/nba/2026', '/players/nfl/extra', '/league/456/matchups/999',
    '/unknown', '', 'no-leading-slash', '/league/456/transactions',
  ]) {
    assert.equal(resolveSleeperTarget(path).ok, false, path || '(empty)');
  }
});

// -------------------------------------------------------------------- proxy

const proxyRequest = (method = 'GET') => new Request('https://example.test/api/sleeper/draft/789/picks', { method });

test('the Sleeper proxy refuses unauthenticated callers', async () => {
  let upstreamCalled = false;
  const response = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => null,
    fetchFn: async () => { upstreamCalled = true; return new Response('[]'); },
  });
  assert.equal(response.status, 401);
  assert.equal(upstreamCalled, false, 'must not reach Sleeper before authenticating');
  assert.equal((await response.json()).error.code, 'UNAUTHENTICATED');
});

test('the Sleeper proxy is read-only', async () => {
  const response = await handleSleeperProxy({
    request: proxyRequest('POST'),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response('[]'),
  });
  assert.equal(response.status, 405);
});

test('an authenticated allowlisted read passes through without shared-CDN caching', async () => {
  const response = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async (url) => {
      assert.equal(url, 'https://api.sleeper.app/v1/draft/789/picks');
      return new Response('[{"pick_no":1}]', { status: 200 });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('cdn-cache-control'), null);
  assert.equal(response.headers.get('vercel-cdn-cache-control'), null);
  assert.deepEqual(await response.json(), [{ pick_no: 1 }]);
});

test('oversize upstream payloads are refused, by header and by body', async () => {
  const byHeader = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response('[]', { headers: { 'content-length': '9000000' } }),
  });
  assert.equal(byHeader.status, 502);
  assert.equal((await byHeader.json()).error.code, 'UPSTREAM_TOO_LARGE');

  // content-length absent or wrong: the real body must still be checked.
  const byBody = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response('x'.repeat(4_000_001)),
  });
  assert.equal(byBody.status, 502);
  assert.equal((await byBody.json()).error.code, 'UPSTREAM_TOO_LARGE');
});

test('the size guard measures UTF-8 bytes, not UTF-16 code units', async () => {
  // `String.length` counts UTF-16 code units. Sleeper payloads carry non-ASCII
  // player names, so a body well under the cap by `.length` can be well over it
  // in the bytes the platform actually measures — the guard would pass it
  // through and the response would fail downstream with an opaque error.
  const body = '中'.repeat(1_400_000); // 1.4M code units, 4.2M UTF-8 bytes
  assert.ok(body.length < 4_000_000, 'the probe must be under the cap by code units');
  assert.ok(new TextEncoder().encode(body).byteLength > 4_000_000, 'and over it by bytes');

  const response = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response(body),
  });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, 'UPSTREAM_TOO_LARGE');
});

test('a multi-byte payload under the cap is still passed through intact', async () => {
  // The guard must not become a mojibake source: the bytes are counted, and the
  // body is returned byte-for-byte.
  const payload = JSON.stringify([{ first_name: 'Amon-Ra', last_name: 'St. Brown', note: '中文' }]);
  const response = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response(payload, { headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ first_name: 'Amon-Ra', last_name: 'St. Brown', note: '中文' }]);
});

test('upstream failures degrade to a typed error, never a fabricated body', async () => {
  const unreachable = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => { throw new TypeError('network down'); },
  });
  assert.equal(unreachable.status, 502);
  assert.equal((await unreachable.json()).error.code, 'SLEEPER_UNREACHABLE');

  const upstreamError = await handleSleeperProxy({
    request: proxyRequest(),
    pathname: '/draft/789/picks',
    search: new URLSearchParams(),
    getSession: () => ({ user: { id: 'local-operator' } }),
    fetchFn: async () => new Response('nope', { status: 503 }),
  });
  assert.equal(upstreamError.status, 502);
  assert.equal((await upstreamError.json()).error.code, 'SLEEPER_HTTP_ERROR');
});

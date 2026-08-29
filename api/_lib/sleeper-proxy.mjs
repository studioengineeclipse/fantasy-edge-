// Authenticated, allowlisted, size-gated Sleeper read proxy.
//
// Auth is required. Left open, this endpoint would let anyone spend the app's
// shared Sleeper origin and rate-limit budget through our infrastructure.
//
// Caching: responses are `no-store` and carry no shared-CDN cache headers.
// These responses sit behind a session cookie, so putting them in a shared
// cache would need auth to provably run before the cache lookup — an ambiguity
// worth avoiding for a private single-operator app. Shared caching can be added
// later behind an explicit regression test (authenticated -> 200, same URL
// unauthenticated -> 401, and the 200 never cached). It would not reduce edge
// request counts anyway, since those are billed whether served from cache
// or not.

import { MAX_UPSTREAM_BYTES, resolveSleeperTarget } from './sleeper-allowlist.mjs';

const PRIVATE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: PRIVATE_HEADERS });
}

function fail(code, message, status) {
  return json({ ok: false, error: { code, message } }, status);
}

/**
 * @param {object} deps
 * @param {Request} deps.request
 * @param {string} deps.pathname          Sleeper path after /api/sleeper
 * @param {URLSearchParams} deps.search
 * @param {() => unknown | null} deps.getSession
 * @param {typeof fetch} [deps.fetchFn]
 */
export async function handleSleeperProxy({ request, pathname, search, getSession, fetchFn = fetch }) {
  if (request.method !== 'GET') {
    return fail('METHOD_NOT_ALLOWED', 'The Sleeper proxy is read-only', 405);
  }
  if (!getSession()) {
    return fail('UNAUTHENTICATED', 'Authentication required', 401);
  }

  const target = resolveSleeperTarget(pathname, search);
  if (!target.ok) return fail(target.code, target.message, 400);

  let upstream;
  try {
    upstream = await fetchFn(target.url, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': 'b1mu-fantasy-edge/1.0' },
    });
  } catch (error) {
    return fail(
      'SLEEPER_UNREACHABLE',
      `Sleeper request failed before a response: ${error instanceof Error ? error.name : 'unknown'}`,
      502,
    );
  }

  if (!upstream.ok) {
    return fail('SLEEPER_HTTP_ERROR', `Sleeper responded with ${upstream.status}`, 502);
  }

  // Refuse oversize payloads rather than letting the platform reject the
  // response with an opaque error. Trust the declared length when present, and
  // re-check the real body, since content-length can be absent or wrong.
  const declared = Number(upstream.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_UPSTREAM_BYTES) {
    return fail('UPSTREAM_TOO_LARGE', 'Sleeper response exceeds the bounded proxy limit', 502);
  }

  // Read the body ONCE as bytes. `String.length` counts UTF-16 code units, not
  // bytes: Sleeper payloads carry non-ASCII player names, so a text-length check
  // lets a body that is comfortably under the cap by `.length` be well over it
  // in the bytes the platform actually measures. The cap is a byte cap, so it is
  // measured in bytes.
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (bytes.byteLength > MAX_UPSTREAM_BYTES) {
    return fail('UPSTREAM_TOO_LARGE', 'Sleeper response exceeds the bounded proxy limit', 502);
  }

  return new Response(bytes, { status: 200, headers: PRIVATE_HEADERS });
}

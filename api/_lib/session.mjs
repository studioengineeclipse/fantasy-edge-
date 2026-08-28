// Session and preference cookies.
//
// Ported near-verbatim from the capsule's apps/local-runtime/auth.mjs
// (LocalAuthService). That implementation's constant-time token comparison,
// HMAC-signed payload, expiry check and tamper rejection were already tested;
// re-deriving them against Web Crypto would add mutation surface for nothing.
// Vercel's Node runtime provides node:crypto, so the proven code carries over.
//
// Two changes from the original:
//   1. Cookies are Secure in production (the original defaulted to insecure for
//      localhost development).
//   2. Signatures are domain-separated by purpose. The original signed a single
//      cookie, so a bare HMAC was unambiguous. This deployment has two cookies
//      (session and prefs) under one secret, and without separation a valid
//      prefs payload could be replayed into the session slot. Every signature
//      now covers a purpose label, so the two are not interchangeable.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'b1mu_session';
export const PREFS_COOKIE = 'b1mu_prefs';

const SESSION_PURPOSE = 'session:v1';
const PREFS_PURPOSE = 'prefs:v1';
const SESSION_TTL_SECONDS = 86_400;
const MAX_PREFS_BYTES = 2_048;
const MAX_FIELD_LENGTH = 64;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

/** Constant-time compare over fixed-width digests, so length never leaks. */
export function constantTimeEqual(a, b) {
  return timingSafeEqual(digest(String(a)), digest(String(b)));
}

export function parseCookies(header) {
  const values = new Map();
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    values.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return values;
}

const encode = (value) => Buffer.from(value).toString('base64url');
const decode = (value) => Buffer.from(value, 'base64url').toString('utf8');

function sign(secret, purpose, payload) {
  return createHmac('sha256', secret).update(`${purpose}.${payload}`).digest('base64url');
}

function seal(secret, purpose, body) {
  const payload = encode(JSON.stringify(body));
  return `${payload}.${sign(secret, purpose, payload)}`;
}

function unseal(secret, purpose, raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const separator = raw.lastIndexOf('.');
  if (separator <= 0) return null;
  const payload = raw.slice(0, separator);
  const signature = raw.slice(separator + 1);
  if (!constantTimeEqual(signature, sign(secret, purpose, payload))) return null;
  try {
    return JSON.parse(decode(payload));
  } catch {
    return null;
  }
}

function cookieAttributes({ secure, maxAge }) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

// ---------------------------------------------------------------- session

export function createSessionCookie(secret, { now = () => new Date(), secure = true } = {}) {
  const exp = Math.floor(now().getTime() / 1000) + SESSION_TTL_SECONDS;
  const value = seal(secret, SESSION_PURPOSE, { userId: 'local-operator', exp });
  return `${SESSION_COOKIE}=${value}; ${cookieAttributes({ secure, maxAge: SESSION_TTL_SECONDS })}`;
}

export function clearSessionCookie({ secure = true } = {}) {
  return `${SESSION_COOKIE}=; ${cookieAttributes({ secure, maxAge: 0 })}`;
}

export function readSession(secret, cookieHeader, { now = () => new Date() } = {}) {
  if (!secret) return null;
  const decoded = unseal(secret, SESSION_PURPOSE, parseCookies(cookieHeader).get(SESSION_COOKIE));
  if (!decoded) return null;
  if (decoded.userId !== 'local-operator' || !Number.isInteger(decoded.exp)) return null;
  if (decoded.exp <= Math.floor(now().getTime() / 1000)) return null;
  return { user: { id: decoded.userId } };
}

// ------------------------------------------------------------------ prefs

/**
 * Non-secret workspace configuration only: which Sleeper account and league
 * this device is looking at. Never credentials.
 */
export function createPrefsCookie(secret, prefs, { secure = true } = {}) {
  // Reject over-long identifiers rather than truncating them. Slicing a
  // 100-character username down to 64 could silently address a *different*
  // Sleeper account that happens to exist at the truncated name, which is a
  // wrong answer dressed up as a valid one.
  const field = (value, name) => {
    if (typeof value !== 'string') return null;
    if (value.length > MAX_FIELD_LENGTH) throw new Error(`preferences field ${name} is too large`);
    return value;
  };
  const body = {
    sleeperUsername: field(prefs?.sleeperUsername, 'sleeperUsername'),
    sleeperUserId: field(prefs?.sleeperUserId, 'sleeperUserId'),
    season: /^\d{4}$/.test(String(prefs?.season ?? '')) ? String(prefs.season) : null,
    leagueId: field(prefs?.leagueId, 'leagueId'),
  };
  const value = seal(secret, PREFS_PURPOSE, body);
  if (Buffer.byteLength(value) > MAX_PREFS_BYTES) throw new Error('preferences payload too large');
  return `${PREFS_COOKIE}=${value}; ${cookieAttributes({ secure, maxAge: 31_536_000 })}`;
}

export function clearPrefsCookie({ secure = true } = {}) {
  return `${PREFS_COOKIE}=; ${cookieAttributes({ secure, maxAge: 0 })}`;
}

export function readPrefs(secret, cookieHeader) {
  if (!secret) return null;
  const raw = parseCookies(cookieHeader).get(PREFS_COOKIE);
  if (typeof raw === 'string' && Buffer.byteLength(raw) > MAX_PREFS_BYTES) return null;
  const decoded = unseal(secret, PREFS_PURPOSE, raw);
  if (!decoded || typeof decoded !== 'object') return null;
  return {
    sleeperUsername: typeof decoded.sleeperUsername === 'string' ? decoded.sleeperUsername : null,
    sleeperUserId: typeof decoded.sleeperUserId === 'string' ? decoded.sleeperUserId : null,
    season: /^\d{4}$/.test(String(decoded.season ?? '')) ? String(decoded.season) : null,
    leagueId: typeof decoded.leagueId === 'string' ? decoded.leagueId : null,
  };
}

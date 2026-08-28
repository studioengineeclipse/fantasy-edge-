// Read-only Sleeper path allowlist and payload gate.
//
// Two jobs:
//
// 1. Confine the proxy to documented read-only Sleeper endpoints. Anything not
//    matched here is rejected, so this cannot become a general-purpose open
//    relay pointed at arbitrary hosts or write paths.
//
// 2. Keep the player universe bounded. Sleeper's full `/players/nfl` map is
//    roughly 5 MB, and a Vercel function response above ~4.5 MB is rejected by
//    the platform — so an unfiltered player fetch is not a slow request, it is
//    a guaranteed production failure. Sleeper documents `position` and `active`
//    filters; this gate makes a validated `position` mandatory, turning a
//    latent 500 into an enforced contract at the edge of the system.

export const ALLOWED_POSITIONS = new Set(['QB', 'RB', 'WR', 'TE']);

/** Responses larger than this are refused rather than returned truncated. */
export const MAX_UPSTREAM_BYTES = 4_000_000;

const SEGMENT = '[A-Za-z0-9_-]{1,64}';
const SEASON = '\\d{4}';
const WEEK = '\\d{1,2}';

const ALLOWED_PATHS = [
  new RegExp(`^/user/${SEGMENT}$`),
  new RegExp(`^/user/${SEGMENT}/leagues/nfl/${SEASON}$`),
  new RegExp(`^/user/${SEGMENT}/drafts/nfl/${SEASON}$`),
  new RegExp(`^/league/${SEGMENT}$`),
  new RegExp(`^/league/${SEGMENT}/rosters$`),
  new RegExp(`^/league/${SEGMENT}/users$`),
  new RegExp(`^/league/${SEGMENT}/matchups/${WEEK}$`),
  new RegExp(`^/league/${SEGMENT}/transactions/${WEEK}$`),
  new RegExp(`^/league/${SEGMENT}/traded_picks$`),
  new RegExp(`^/league/${SEGMENT}/drafts$`),
  new RegExp(`^/draft/${SEGMENT}$`),
  new RegExp(`^/draft/${SEGMENT}/picks$`),
  new RegExp(`^/draft/${SEGMENT}/traded_picks$`),
  /^\/state\/nfl$/,
];

/**
 * @param {string} pathname  Sleeper path, e.g. "/draft/123/picks"
 * @param {URLSearchParams} search
 * @returns {{ ok: true, url: string } | { ok: false, code: string, message: string }}
 */
export function resolveSleeperTarget(pathname, search = new URLSearchParams()) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) {
    return { ok: false, code: 'INVALID_PATH', message: 'Sleeper path must start with /' };
  }
  if (pathname.includes('..') || pathname.includes('//')) {
    return { ok: false, code: 'INVALID_PATH', message: 'Sleeper path contains an illegal segment' };
  }

  // The player universe is the one endpoint that must carry a filter.
  if (pathname === '/players/nfl') {
    const position = String(search.get('position') ?? '').toUpperCase();
    if (!ALLOWED_POSITIONS.has(position)) {
      return {
        ok: false,
        code: 'PLAYER_FILTER_REQUIRED',
        message:
          'The full Sleeper player map exceeds the platform response limit. '
          + 'Request one position at a time: ?position=QB|RB|WR|TE&active=true',
      };
    }
    return { ok: true, url: `https://api.sleeper.app/v1/players/nfl?position=${position}&active=true` };
  }

  if (!ALLOWED_PATHS.some((pattern) => pattern.test(pathname))) {
    return { ok: false, code: 'PATH_NOT_ALLOWED', message: 'Sleeper path is not on the read-only allowlist' };
  }

  return { ok: true, url: `https://api.sleeper.app/v1${pathname}` };
}

// Authenticated read-only Sleeper proxy — the transport for browser-side
// draft polling and the player universe.
//
// The browser never talks to Sleeper directly: routing through here keeps the
// read-only boundary enforceable server-side, keeps the allowlist and payload
// gate in one place, and avoids depending on Sleeper's CORS behavior.

import { readConfig } from '../_lib/config.mjs';
import { readSession } from '../_lib/session.mjs';
import { handleSleeperProxy } from '../_lib/sleeper-proxy.mjs';

export async function handler(request) {
  const config = readConfig();
  const url = new URL(request.url);

  // Everything after /api/sleeper is the Sleeper path.
  const pathname = url.pathname.replace(/^\/api\/sleeper/, '') || '/';

  return handleSleeperProxy({
    request,
    pathname,
    search: url.searchParams,
    // No secrets configured means no valid session can exist, so this stays
    // closed rather than falling open.
    getSession: () => (config.setupRequired
      ? null
      : readSession(config.sessionSecret, request.headers.get('cookie'))),
  });
}

export default { fetch: handler };

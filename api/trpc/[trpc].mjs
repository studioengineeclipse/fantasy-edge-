// tRPC over the Vercel Node runtime, via the Web fetch adapter.
//
// Cookies set inside a procedure (sync writes prefs, logout clears both) are
// collected during the call and appended to the outgoing response, since the
// adapter hands back a finished Response.

import { fetchRequestHandler } from '@trpc/server/adapters/fetch';

import { readConfig, setupRequiredPayload } from '../_lib/config.mjs';
import { appRouter, buildContext } from '../_lib/trpc-app.mjs';

export function formatTrpcErrorLog({ error, path }) {
  const safePath = typeof path === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(path)
    ? path
    : '<invalid-path>';
  const safeCode = typeof error?.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(error.code)
    ? error.code
    : 'UNKNOWN';
  return `[trpc] ${safePath}: ${safeCode}`;
}

export async function handler(request) {
  const config = readConfig();

  // Without credentials there is no session to verify, so every authenticated
  // procedure would fail anyway. Answering once, clearly, beats a wall of
  // opaque 401s that look like a bug rather than missing configuration.
  if (config.setupRequired) {
    return Response.json(
      { error: { code: 'SETUP_REQUIRED', ...setupRequiredPayload(config) } },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }

  const cookies = [];
  const response = await fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: () => buildContext({
      request,
      config,
      setCookie: (cookie) => cookies.push(cookie),
    }),
    onError({ error, path }) {
      // Never log request bodies or cookies: they carry the session and the
      // operator's workspace identity. Exception messages are omitted too:
      // authorization errors can contain league and draft selectors.
      console.error(formatTrpcErrorLog({ error, path }));
    },
  });

  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  for (const cookie of cookies) headers.append('set-cookie', cookie);

  return new Response(response.body, { status: response.status, headers });
}

export default { fetch: handler };

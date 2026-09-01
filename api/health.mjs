// Liveness + setup state. Deliberately public and secret-free: it must answer
// before credentials exist, so an operator can tell a broken deployment from an
// unconfigured one.
import { readConfig } from './_lib/config.mjs';
import { resolveEgressAuthority } from './_lib/egress.mjs';

export function handler() {
  const config = readConfig();
  const sourceRevision = typeof process.env.VERCEL_GIT_COMMIT_SHA === 'string'
    && /^[0-9a-f]{40}$/i.test(process.env.VERCEL_GIT_COMMIT_SHA)
    ? process.env.VERCEL_GIT_COMMIT_SHA.toLowerCase()
    : 'UNKNOWN';
  return Response.json(
    {
      ok: true,
      status: 'ok',
      service: 'b1mu-fantasy-edge',
      setupRequired: config.setupRequired,
      missing: config.missing,           // names only, never values
      sourceRevision,
      // Reports the authority state precisely, so "we have a key" is never
      // mistaken for "we may transmit".
      aiEgress: resolveEgressAuthority({
        openaiApiKey: config.openaiApiKey,
        egressEnabled: config.egressEnabled,
        autonomousEgressEnabled: config.autonomousEgressEnabled,
        approvedPolicyHash: config.approvedEgressPolicyHash,
      }).state,
      observedAt: new Date().toISOString(),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export default { fetch: handler };

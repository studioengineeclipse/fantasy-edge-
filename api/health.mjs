// Liveness + setup state. Deliberately public and secret-free: it must answer
// before credentials exist, so an operator can tell a broken deployment from an
// unconfigured one.
import { readConfig } from './_lib/config.mjs';

export default function handler() {
  const config = readConfig();
  return Response.json(
    {
      ok: true,
      status: 'ok',
      service: 'b1mu-fantasy-edge',
      setupRequired: config.setupRequired,
      missing: config.missing,           // names only, never values
      aiLayer: config.openaiApiKey ? 'CONFIGURED' : 'DETERMINISTIC_ONLY',
      observedAt: new Date().toISOString(),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

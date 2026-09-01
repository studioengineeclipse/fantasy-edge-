// Recovery-token exchange. Ported from the capsule's LocalAuthService: a
// constant-time comparison against the configured token, then an HMAC-signed
// session cookie. Fails closed when the deployment has no credentials.
import { readConfig, setupRequiredPayload } from '../_lib/config.mjs';
import { constantTimeEqual, createSessionCookie } from '../_lib/session.mjs';

const headers = { 'cache-control': 'no-store' };

export async function handler(request) {
  if (request.method !== 'POST') {
    return Response.json({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST required' } }, { status: 405, headers });
  }

  const config = readConfig();
  if (config.setupRequired) {
    return Response.json({ ok: false, error: { code: 'SETUP_REQUIRED', ...setupRequiredPayload(config) } }, { status: 503, headers });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: { code: 'INVALID_REQUEST', message: 'JSON body required' } }, { status: 400, headers });
  }

  if (typeof body?.token !== 'string' || !constantTimeEqual(body.token, config.accessToken)) {
    return Response.json({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Invalid recovery token' } }, { status: 401, headers });
  }

  return Response.json(
    { ok: true, data: { authenticated: true, method: 'recovery-token' } },
    { status: 200, headers: { ...headers, 'set-cookie': createSessionCookie(config.sessionSecret, { secure: config.secureCookies }) } },
  );
}

export default { fetch: handler };

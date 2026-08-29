// Runtime configuration and the fail-closed setup boundary.
//
// The capsule's local runtime threw on startup when B1MU_ACCESS_TOKEN or
// B1MU_SESSION_SECRET were missing. A serverless function that throws on boot
// just returns an opaque 500, which tells the operator nothing. Instead this
// reports a structured SETUP_REQUIRED state that the UI can render, while
// still refusing every authenticated route. Missing secrets must never mean
// "allow" — the project's own doctrine is authority-defaults-to-deny.

const MIN_TOKEN_LENGTH = 20;
const MIN_SECRET_LENGTH = 32;

export function readConfig(env = process.env) {
  const accessToken = typeof env.B1MU_ACCESS_TOKEN === 'string' ? env.B1MU_ACCESS_TOKEN : '';
  const sessionSecret = typeof env.B1MU_SESSION_SECRET === 'string' ? env.B1MU_SESSION_SECRET : '';

  const missing = [];
  if (accessToken.length < MIN_TOKEN_LENGTH) missing.push('B1MU_ACCESS_TOKEN');
  if (sessionSecret.length < MIN_SECRET_LENGTH) missing.push('B1MU_SESSION_SECRET');

  return {
    accessToken,
    sessionSecret,
    openaiApiKey: typeof env.OPENAI_API_KEY === 'string' ? env.OPENAI_API_KEY : '',
    // Two independent, default-off authorizations. Neither is inferred from key
    // presence: a key proves the app COULD call a model, not that it MAY send
    // this operator's private league state to one. Autonomous egress is the
    // stronger grant — it transmits with nobody watching — so it is separate.
    egressEnabled: env.B1MU_AI_EGRESS_ENABLED === '1',
    autonomousEgressEnabled: env.B1MU_AUTONOMOUS_AI_EGRESS_ENABLED === '1',
    // Optional: pins approval to one exact outbound envelope.
    approvedEgressPolicyHash: typeof env.B1MU_AI_EGRESS_POLICY_HASH === 'string' && env.B1MU_AI_EGRESS_POLICY_HASH
      ? env.B1MU_AI_EGRESS_POLICY_HASH
      : null,
    // Secure cookies everywhere except an explicit local HTTP run.
    secureCookies: env.B1MU_INSECURE_COOKIES !== '1',
    setupRequired: missing.length > 0,
    missing,
  };
}

/** Shape returned to the client so it can render an actionable setup screen. */
export function setupRequiredPayload(config) {
  return {
    setupRequired: true,
    missing: config.missing,
    message:
      'This deployment has no operator credentials configured. Set the listed environment '
      + 'variables in the Vercel project, then redeploy — Vercel applies environment changes '
      + 'only to new deployments.',
  };
}

// One gate that runs every check and writes a machine-readable proof bundle.
//
// Modeled on the capsule's scripts/validate.mjs, and deliberately keeps its
// verdict discipline: a gate this environment cannot execute is reported
// INDETERMINATE, never PASS. The capsule's own phase-a-foundation.md refused to
// call a release production-proven while external gates were unobserved, and
// the B1μ-DQAS ΩΣ13 rule the project is built on is that an assumption is never
// silently promoted to a fact.

import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const results = [];

function gate(name, command, args) {
  process.stdout.write(`\n=== ${name} ===\n`);
  const result = spawnSync(command, args, { stdio: 'inherit' });
  const status = result.status === 0 ? 'PASS' : 'FAIL';
  results.push({ gate: name, status });
  return status === 'PASS';
}

let ok = true;
ok = gate('typecheck', 'node', ['scripts/typecheck.mjs']) && ok;
ok = gate('build', 'npm', ['run', 'build', '--workspace', '@b1mu/web']) && ok;
ok = gate('tests', 'node', [
  '--test',
  'packages/hash/test/sha256.test.mjs',
  'packages/contracts/test/contracts.test.mjs',
  'packages/sleeper/test/client.test.mjs',
  'packages/state/test/runtime-state.test.mjs',
  ...['live-draft-core', 'live-draft-projection', 'live-draft-runtime', 'live-draft-coordinator',
      'live-draft-client-state', 'live-draft-view-model', 'sse-parser', 'sleeper-draft-client',
      'player-cache-policy', 'latest-analysis-controller', 'draft-intelligence',
      'league-intelligence-core', 'player-view', 'sleeper-normalize', 'source-evidence']
    .map((name) => `packages/engine/test/${name}.test.mjs`),
  'api/_lib/security.test.mjs',
  'api/_lib/ask-omega.test.mjs',
  'api/_lib/egress.test.mjs',
  'api/_lib/router.test.mjs',
  'web/src/lib/draft-integrity.test.mjs',
  'web/src/lib/analysis-lease.test.mjs',
  'web/src/lib/device-boundary.test.mjs',
  'web/src/shared/sync-status.test.mjs',
  'api/_lib/draft-authority.test.mjs',
  'api/_lib/sleeper-adapter.test.mjs',
]) && ok;
ok = gate('bundle-check', 'node', ['scripts/check-bundle.mjs']) && ok;
ok = gate('secret-scan', 'node', ['scripts/secret-scan.mjs']) && ok;
ok = gate('mutation-check', 'node', ['scripts/mutation-check.mjs']) && ok;

// Gates that genuinely cannot run in this build environment. Recorded, not
// guessed at, and not counted as passes.
const indeterminate = [
  {
    gate: 'live-sleeper-connectivity',
    status: 'INDETERMINATE',
    reason: 'The build network refuses api.sleeper.app (agent proxy returns 403 to CONNECT). '
      + 'All Sleeper behavior is tested through injected fetch doubles, as the capsule\'s own '
      + 'tests are. No live payload is fabricated. Resolves only from the deployed function.',
  },
  {
    gate: 'real-browser-fidelity',
    status: 'INDETERMINATE',
    reason: 'No browser executor is available here. The eight NAV surfaces are verified '
      + 'structurally (typecheck, build, component contract), not by rendering.',
  },
  {
    gate: 'ios-pwa-backgrounding',
    status: 'INDETERMINATE',
    reason: 'Suspend/resume behavior is covered by observer unit tests, not by a real device.',
  },
  {
    gate: 'openai-transport-contract',
    status: 'INDETERMINATE',
    reason: 'No OPENAI_API_KEY is configured, and model egress additionally requires the '
      + 'default-off B1MU_AI_EGRESS_ENABLED / B1MU_AUTONOMOUS_AI_EGRESS_ENABLED grants. The '
      + 'authority gate, envelope minimization and policy-hash fencing are proven against '
      + 'stubs; the live provider transport is not exercised until Gate C.',
  },
];

const receipt = {
  service: 'b1mu-fantasy-edge',
  generatedAt: new Date().toISOString(),
  commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
  executed: results,
  notExecuted: indeterminate,
  verdict: ok ? 'LOCAL_GATES_PASS' : 'LOCAL_GATES_FAIL',
  note: 'Local gates passing does not mean the deployment works. Deployment is proven '
    + 'separately at Gate A (reachable), Gate B (authenticated + live Sleeper) and '
    + 'Gate C (model layers).',
};

await mkdir('docs/proof', { recursive: true });
await writeFile('docs/proof/DEPLOY_RECEIPT.json', `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');

console.log('\n================ VERIFICATION SUMMARY ================');
for (const entry of results) console.log(`${entry.status.padEnd(14)} ${entry.gate}`);
for (const entry of indeterminate) console.log(`${entry.status.padEnd(14)} ${entry.gate}`);
console.log(`\nVerdict: ${receipt.verdict}`);
console.log('Wrote docs/proof/DEPLOY_RECEIPT.json');

if (!ok) process.exit(1);

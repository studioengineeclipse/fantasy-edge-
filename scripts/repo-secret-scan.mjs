// Repository leak gate — distinct from scripts/secret-scan.mjs.
//
// That one asks "did a server-only secret reach the browser bundle?". This one
// asks a different question: "does a real secret VALUE exist anywhere in tracked
// source, docs, config or workflows?" A credential can be perfectly absent from
// web/dist and still be committed in a README, a .env example, a proof artifact
// or a workflow file — and once pushed, it is public regardless of what the
// bundle contains.
//
// Scope is `git ls-files`: what is tracked is what would be published. Untracked
// scratch files are not the repository.
//
// The hard part is precision. This repo is full of legitimate high-entropy
// strings — Git SHAs, SHA-256 digests in proof receipts, `sha512-…` lockfile
// integrity hashes, base64 asset data. A scanner that flags those is worse than
// none: it trains the operator to ignore it. So entropy alone never fails a
// build. A finding needs a recognized secret SHAPE, or high entropy in an
// assignment to a name that means "secret" — and known-benign forms are
// excluded first.
//
// Two canaries run on every invocation and are checked before the repo scan:
// a synthetic secret MUST be detected, and a legitimate SHA-256 / integrity
// value MUST NOT. If either canary is wrong, the scanner is broken and the gate
// fails — a scanner that cannot prove it still works proves nothing.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

/** Files whose whole point is to contain hashes, or which are not text. */
const SKIP_PATHS = [
  /^package-lock\.json$/,
  /^docs\/proof\/.*\.sha256$/,
  /^MASTER_MANIFEST\.sha256$/,
  /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|pdf|zip|gz)$/i,
];

/** This scanner necessarily contains every pattern it looks for. */
const SELF = 'scripts/repo-secret-scan.mjs';

const MAX_BYTES = 2_000_000;

// --------------------------------------------------------------- shapes

/**
 * Provider-issued credential formats. These are shapes no legitimate hash takes,
 * so a match is a finding on its own.
 */
const SECRET_SHAPES = [
  { name: 'openai-project-key', pattern: /\bsk-proj-[A-Za-z0-9_-]{20,}/ },
  { name: 'openai-key', pattern: /\bsk-[A-Za-z0-9]{32,}/ },
  { name: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: 'aws-access-key-id', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'private-key-block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

/**
 * An assignment to a name that means "secret". The VALUE still has to look like
 * a secret rather than a placeholder or a reference.
 */
const ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|CREDENTIAL)[A-Za-z0-9_]*)\s*[:=]\s*["'`]([^"'`\n]{16,})["'`]/gi;

/**
 * Values that are legitimately high-entropy or are obviously not a live secret.
 * Checked BEFORE anything is reported, because a false positive here is the
 * failure mode that gets the whole gate switched off.
 */
const BENIGN_VALUE = [
  /^sha(?:1|256|384|512)-/,           // lockfile integrity
  /^[0-9a-f]{40}$/,                   // git SHA-1
  /^[0-9a-f]{64}$/,                   // SHA-256 digest
  /^[0-9a-f]{128}$/,                  // SHA-512 digest
  /^\$\{?[A-Za-z_]/,                  // ${VAR} / $VAR interpolation
  /^process\.env\./,
  /^(?:x{4,}|X{4,}|\*{4,}|\.{3,})/,   // redactions
  /^(?:your|my|the|a|an|some|example|sample|placeholder|changeme|replace|set-|generate|paste|<)/i,
  /^[a-z0-9-]+\.(?:vercel\.app|com|dev|io|test|local)(?:\/|$)/i,
  /^(?:https?|data|blob|file):/i,
  /^[A-Za-z0-9_-]+\.(?:mjs|js|ts|tsx|json|md|css|html)$/,
  /\s/,                               // prose, not a credential
];

const isBenign = (value) => BENIGN_VALUE.some((pattern) => pattern.test(value));

/** Shannon entropy in bits per character. */
function entropy(value) {
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    bits -= probability * Math.log2(probability);
  }
  return bits;
}

/** Findings in one file's text. */
export function scanText(path, content) {
  const findings = [];

  for (const { name, pattern } of SECRET_SHAPES) {
    const match = content.match(pattern);
    if (match) findings.push({ path, rule: name, sample: describe(match[0]) });
  }

  for (const match of content.matchAll(ASSIGNMENT)) {
    const [, identifier, value] = match;
    if (isBenign(value)) continue;
    // An opaque, high-entropy value assigned to a secret-shaped name is the
    // signature of a pasted credential. Real secrets are near-random; names,
    // paths and sentences are not.
    if (entropy(value) < 3.5) continue;
    findings.push({ path, rule: `assigned-secret:${identifier}`, sample: describe(value) });
  }

  return findings;
}

/** Never print the value itself — a leak report must not become a second leak. */
function describe(value) {
  return `${value.length} chars, starts "${value.slice(0, 4)}…"`;
}

// -------------------------------------------------------------- canaries

/**
 * Exported so other gates can re-verify the scanner without embedding a
 * synthetic credential of their own — a second file carrying a fake secret is a
 * second place a real one can hide.
 */
export const CANARIES = [
  {
    name: 'a synthetic pasted secret is detected',
    path: 'canary/leak.md',
    content: 'B1MU_ACCESS_TOKEN="7Qk2vX9pLm4TzR8bNc1WjF6sHd0aYeUg"\n',
    mustDetect: true,
  },
  {
    name: 'an OpenAI-shaped key is detected wherever it appears',
    path: 'canary/notes.md',
    content: 'The operator pasted sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 into chat.\n',
    mustDetect: true,
  },
  {
    name: 'a legitimate SHA-256 digest does not trip the scanner',
    path: 'canary/receipt.json',
    content: '{ "lockfileSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }\n',
    mustDetect: false,
  },
  {
    name: 'a lockfile integrity hash does not trip the scanner',
    path: 'canary/lock.json',
    content: '{ "integrity": "sha512-1Q9L4l4gJhBI0lCEnwCFdOZ0PUFQwDPo9EiJXPz1nYqjSaGkFxQ7mZ8kQ==" }\n',
    mustDetect: false,
  },
  {
    name: 'a git commit SHA does not trip the scanner',
    path: 'canary/proof.json',
    content: '{ "commitToken": "154fc7f0a1b2c3d4e5f60718293a4b5c6d7e8f90" }\n',
    mustDetect: false,
  },
  {
    name: 'an env-var reference is not a secret value',
    path: 'canary/config.mjs',
    content: 'const sessionSecret = process.env.B1MU_SESSION_SECRET;\nconst token = "${B1MU_ACCESS_TOKEN}";\n',
    mustDetect: false,
  },
  {
    name: 'setup documentation naming the variables is not a leak',
    path: 'canary/README.md',
    content: 'Set B1MU_ACCESS_TOKEN and B1MU_SESSION_SECRET in the hosting project, then redeploy.\n',
    mustDetect: false,
  },
];

/** Canaries whose result disagrees with what they assert. Empty means healthy. */
export function failingCanaries() {
  const failures = [];
  for (const canary of CANARIES) {
    const detected = scanText(canary.path, canary.content).length > 0;
    if (detected !== canary.mustDetect) {
      failures.push(
        `${canary.name} — expected ${canary.mustDetect ? 'DETECTED' : 'CLEAN'}, got ${detected ? 'DETECTED' : 'CLEAN'}`,
      );
    }
  }
  return failures;
}

// Importing this module for `scanText` must not launch a repository scan.
if (process.argv[1] && process.argv[1].endsWith('repo-secret-scan.mjs')) main();

function main() {
const canaryFailures = failingCanaries();

if (canaryFailures.length) {
  console.error('Repo secret scan FAILED its own canaries — the scanner is broken, so it proves nothing:');
  for (const failure of canaryFailures) console.error(`- ${failure}`);
  process.exit(1);
}

// ------------------------------------------------------------ repo scan

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
  .filter((path) => path !== SELF && !SKIP_PATHS.some((pattern) => pattern.test(path)));

const findings = [];
let scanned = 0;
for (const path of tracked) {
  let size;
  try {
    size = statSync(path).size;
  } catch {
    continue; // tracked but not present in the working tree
  }
  if (size > MAX_BYTES) continue;
  let content;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    continue;
  }
  if (content.includes('\0')) continue; // binary
  scanned += 1;
  findings.push(...scanText(path, content));
}

if (findings.length) {
  console.error('Repo secret scan FAILED — tracked files contain what look like real credentials:');
  for (const finding of findings) console.error(`- ${finding.path} [${finding.rule}] ${finding.sample}`);
  console.error('\nA committed credential is public once pushed. Rotate it, then remove it from history.');
  process.exit(1);
}

console.log(
  `Repo secret scan PASS: ${scanned} tracked files, 0 findings, ${CANARIES.length}/${CANARIES.length} canaries correct`,
);
}

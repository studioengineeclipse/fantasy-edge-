// Adapted from the capsule's scripts/secret-scan.mjs.
//
// Proves the built client carries no server-only secret identifier or key
// pattern. OPENAI_API_KEY, the session secret and the access token live only in
// serverless functions; if any leaked into a browser bundle it would be
// readable by anyone who loads the page.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const patterns = [
  /OPENAI_API_KEY/,
  /B1MU_SESSION_SECRET/,
  /B1MU_ACCESS_TOKEN/,
  /BETTER_AUTH_SECRET/,
  /sk-proj-[A-Za-z0-9_-]+/,
  /sk-[A-Za-z0-9]{20,}/,
];

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collect(path));
    else files.push(path);
  }
  return files;
}

const failures = [];
for (const file of await collect('web/dist')) {
  const content = await readFile(file, 'utf8').catch(() => null);
  if (content === null) continue;
  for (const pattern of patterns) if (pattern.test(content)) failures.push(`${file}: ${pattern}`);
}

if (failures.length) {
  console.error('Client secret scan FAILED:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('Client secret scan PASS: no server-only secret identifiers or key patterns in web/dist');

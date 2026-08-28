// Regression guard for the defect that made the recovered site unrunnable.
//
// The capsule's shipped "static website" was compiled with tsc and never
// bundled, so its output still contained `import { X } from "@b1mu/contracts"`.
// Browsers cannot resolve a bare module specifier without an import map, so the
// page loaded, failed silently at module resolution, and rendered nothing.
//
// This asserts the built client contains no unresolvable static import or
// export-from, and that the service worker never caches an API path.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIST = 'web/dist';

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

// Static `import ... from "x"` / `export ... from "x"` / bare `import "x"`,
// capturing the specifier. Matching the specifier position specifically avoids
// the false positives a naive /from ?"[^.\/]/ grep produces against minified
// code, where object keys and strings can look like import syntax.
const SPECIFIER = /(?:^|[;}\s])(?:import|export)\s*(?:[\w*{},\s]*?\s*from\s*)?["']([^"']+)["']/g;

const failures = [];
const files = await collect(DIST);

for (const file of files.filter((name) => name.endsWith('.js'))) {
  const content = await readFile(file, 'utf8');
  for (const match of content.matchAll(SPECIFIER)) {
    const specifier = match[1];
    const resolvable = specifier.startsWith('./')
      || specifier.startsWith('../')
      || specifier.startsWith('/')
      || specifier.startsWith('http://')
      || specifier.startsWith('https://')
      || specifier.startsWith('data:');
    if (!resolvable) failures.push(`${file}: unresolvable bare specifier "${specifier}"`);
  }
}

// The service worker must never cache a private API response.
const swPath = join(DIST, 'sw.js');
const sw = await readFile(swPath, 'utf8').catch(() => null);
if (sw === null) {
  failures.push('web/dist/sw.js is missing');
} else {
  if (!/pathname\.startsWith\("\/api\/"\)/.test(sw)) {
    failures.push('sw.js does not exclude /api/ from caching');
  }
  if (/__BUILD_VERSION__/.test(sw)) {
    failures.push('sw.js was not version-stamped, so a new deploy would not replace the old shell');
  }
}

// index.html must actually reference a built bundle.
const html = await readFile(join(DIST, 'index.html'), 'utf8').catch(() => '');
if (!/<script[^>]+src="\/assets\/[^"]+\.js"/.test(html)) {
  failures.push('index.html does not reference a hashed build asset');
}

if (failures.length) {
  console.error('Bundle check FAILED:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Bundle check PASS: ${files.length} artifacts, no bare specifiers, sw.js excludes /api/ and is version-stamped`);

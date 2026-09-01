import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const repositoryRoot = new URL('../../../', import.meta.url);

async function loadServiceWorker({ fetchFn }) {
  const source = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8');
  const listeners = new Map();
  const cachePuts = [];
  const cache = {
    addAll: async () => undefined,
    put: async (...args) => { cachePuts.push(args); },
  };
  const self = {
    location: { origin: 'https://fantasy-edge.invalid' },
    addEventListener: (type, listener) => listeners.set(type, listener),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };

  vm.runInNewContext(source, {
    URL,
    Response,
    caches: {
      open: async () => cache,
      match: async () => null,
      keys: async () => [],
      delete: async () => true,
    },
    fetch: fetchFn,
    self,
  }, { filename: 'sw.js' });

  return { listeners, cachePuts };
}

test('a failed navigation response is returned but never replaces the verified offline shell', async () => {
  const upstream = new Response('temporarily unavailable', { status: 503 });
  const { listeners, cachePuts } = await loadServiceWorker({ fetchFn: async () => upstream });
  let responsePromise;

  listeners.get('fetch')({
    request: {
      method: 'GET',
      mode: 'navigate',
      url: 'https://fantasy-edge.invalid/',
    },
    respondWith: (promise) => { responsePromise = promise; },
  });

  const response = await responsePromise;
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(response.status, 503);
  assert.deepEqual(cachePuts, [], 'an upstream error page must not become the offline shell');
});

test('identical source and environment produce byte-identical service workers', async () => {
  const build = () => spawnSync('npm', ['run', 'build', '--workspace', '@b1mu/web'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });

  const firstBuild = build();
  assert.equal(firstBuild.status, 0, firstBuild.stderr || firstBuild.stdout);
  const first = await readFile(new URL('../../../web/dist/sw.js', import.meta.url));

  const secondBuild = build();
  assert.equal(secondBuild.status, 0, secondBuild.stderr || secondBuild.stdout);
  const second = await readFile(new URL('../../../web/dist/sw.js', import.meta.url));

  assert.deepEqual(second, first, 'the build identity must derive from content, not wall-clock time');
});

import test from 'node:test';
import assert from 'node:assert/strict';

import loginFunction from './auth/login.mjs';
import healthFunction from './health.mjs';
import sleeperFunction from './sleeper/[...path].mjs';
import trpcFunction, * as trpcModule from './trpc/[trpc].mjs';

const functions = [
  {
    name: 'health',
    entrypoint: healthFunction,
    request: new Request('https://fantasy-edge.invalid/api/health'),
  },
  {
    name: 'login',
    entrypoint: loginFunction,
    request: new Request('https://fantasy-edge.invalid/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  },
  {
    name: 'sleeper proxy',
    entrypoint: sleeperFunction,
    request: new Request('https://fantasy-edge.invalid/api/sleeper/state/nfl'),
  },
  {
    name: 'tRPC',
    entrypoint: trpcFunction,
    request: new Request('https://fantasy-edge.invalid/api/trpc/dashboard', { method: 'POST' }),
  },
];

for (const fixture of functions) {
  test(`${fixture.name} exposes Vercel's fetch Web Handler contract`, async () => {
    assert.equal(typeof fixture.entrypoint?.fetch, 'function');
    const response = await fixture.entrypoint.fetch(fixture.request);
    assert.ok(response instanceof Response);
  });
}

test('tRPC operational logs omit exception messages that may contain workspace selectors', () => {
  const line = trpcModule.formatTrpcErrorLog?.({
    path: 'fantasy.refreshDraft',
    error: {
      code: 'FORBIDDEN',
      message: 'Draft draft-secret is not in league league-secret',
    },
  });

  assert.equal(line, '[trpc] fantasy.refreshDraft: FORBIDDEN');
  assert.ok(!line.includes('draft-secret'));
  assert.ok(!line.includes('league-secret'));
});

test('health binds its public receipt to the source revision exposed by the runtime', async () => {
  const previous = process.env.VERCEL_GIT_COMMIT_SHA;
  process.env.VERCEL_GIT_COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567';
  try {
    const response = await healthFunction.fetch(
      new Request('https://fantasy-edge.invalid/api/health'),
    );
    const body = await response.json();
    assert.equal(body.sourceRevision, '0123456789abcdef0123456789abcdef01234567');
  } finally {
    if (previous === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = previous;
  }
});

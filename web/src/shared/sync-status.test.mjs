import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Source-level assertions: these are .ts files consumed by Vite, so the test
// reads them rather than importing. The point is to pin the contract, including
// the fact that the recovered source declares the union twice.

const ui = readFileSync(new URL('./fantasy-sync-ui.ts', import.meta.url), 'utf8');
const policy = readFileSync(new URL('./fantasy-sync-policy.ts', import.meta.url), 'utf8');

const unionOf = (source) => {
  const match = source.match(/export type SyncUiStatus = ([^;]+);/);
  assert.ok(match, 'SyncUiStatus must be declared');
  return match[1].split('|').map((part) => part.trim().replace(/"/g, '')).sort();
};

test('both duplicated SyncUiStatus declarations agree', () => {
  assert.deepEqual(unionOf(ui), unionOf(policy), 'the two copies must not drift');
});

test('"partial" is present in both declarations', () => {
  for (const [name, source] of [['ui', ui], ['policy', policy]]) {
    assert.ok(unionOf(source).includes('partial'), `${name} is missing "partial"`);
  }
});

test('partial is treated as a terminal status the reconciler can settle on', () => {
  // Without this, a partial sync leaves the UI stuck in "running" forever,
  // because the reconcile branch would never recognise the persisted status.
  assert.match(ui, /TERMINAL_SYNC_STATUSES/);
  assert.match(ui, /"completed",\s*"partial",\s*"failed"/);
  assert.match(ui, /event\.type === "partial"/);
});

test('the reconcile branch settles on any terminal status, not just two', () => {
  assert.doesNotMatch(
    ui,
    /persistedStatus === "completed" \|\| event\.persistedStatus === "failed"/,
    'the original two-status check would strand partial syncs',
  );
});

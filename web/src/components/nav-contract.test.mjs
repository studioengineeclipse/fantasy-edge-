// The eight-surface claim, verified structurally.
//
// The receipt says this deployment carries all eight recovered NAV surfaces and
// the ?route= deep link. No browser executor is available here, so rendering
// stays INDETERMINATE — but the CONTRACT can be proven from source: which names
// exist, in what order, which component each route reaches, and that a
// ?route= value is validated against NAV rather than trusted.
//
// Source is parsed rather than imported because these are .tsx modules with JSX
// and path aliases; a structural claim does not need a bundler, and reading the
// shipped text is the more direct evidence.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panels = readFileSync(new URL('./FantasyPanels.tsx', import.meta.url), 'utf8');
const center = readFileSync(new URL('../pages/FantasyCommandCenter.tsx', import.meta.url), 'utf8');

const EXPECTED = ['Ω Home', 'Edge', 'Matchup', 'Players', 'Draft', 'Waivers', 'Trades', 'Ask Ω'];

/** The `name:` values of the NAV array literal, in declaration order. */
function navNames(source) {
  const block = source.match(/export const NAV[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(block, 'NAV must be a module-level array literal');
  return [...block[1].matchAll(/name:\s*"([^"]+)"/g)].map((match) => match[1]);
}

/** The members of the RouteName union. */
function routeNames(source) {
  const declaration = source.match(/export type RouteName\s*=\s*([^;]+);/);
  assert.ok(declaration, 'RouteName must be an exported union');
  return [...declaration[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

test('there are exactly eight route names, and they are the recovered eight', () => {
  const routes = routeNames(panels);
  assert.equal(routes.length, 8, 'the eight-surface claim is a count, not an approximation');
  assert.deepEqual(routes, EXPECTED);
});

test('NAV renders every route exactly once, in the recovered order', () => {
  const names = navNames(panels);
  assert.deepEqual(names, EXPECTED, 'NAV order is part of the recovered surface');
  assert.equal(new Set(names).size, names.length, 'a duplicated tab would shadow a surface');
});

test('RouteName and NAV cannot drift apart', () => {
  // Either list can be edited alone; the contract is that they agree.
  assert.deepEqual([...navNames(panels)].sort(), [...routeNames(panels)].sort());
});

test('a ?route= value is validated against NAV, never trusted', () => {
  const deepLink = center.match(/useState<RouteName>\(\(\) => \{([\s\S]*?)\}\);/);
  assert.ok(deepLink, 'the route is initialized from the query string');
  const body = deepLink[1];
  assert.match(body, /get\("route"\)/, 'the deep link reads ?route=');
  assert.match(body, /NAV\.some\(/, 'an arbitrary ?route= value must be checked against NAV');
  assert.match(body, /"Ω Home"/, 'and an unrecognized value falls back to the home surface');
});

test('Draft reaches LiveDraftOmega and every other route reaches RoutePanel', () => {
  const branch = center.match(/const routeContent = route === "Draft"([\s\S]*?);\n\n/);
  assert.ok(branch, 'the route branch must be a single decision, not scattered conditionals');
  const [truthy, falsy] = branch[1].split(/\n\s*:\s/);
  assert.match(truthy, /<LiveDraftOmega/);
  assert.match(falsy, /<RoutePanel/);
  assert.ok(!/<LiveDraftOmega/.test(falsy), 'only the Draft surface mounts the draft runtime');
});

test('the draft surface is bound to the workspace-scoped private queue', () => {
  assert.match(center, /queueStore=\{queueStore\}/, 'the queue must be a private device record');
});

test('every NAV entry is reachable from both layouts', () => {
  // Desktop renders SideNav; the mobile bar maps NAV directly. A surface that
  // exists in the union but is unreachable on a phone is not a shipped surface.
  assert.match(center, /<SideNav route=\{route\} setRoute=\{setRoute\}/);
  assert.match(center, /\{NAV\.map\(\(item\) => \{/);
  assert.match(panels, /export function SideNav/);
  const sideNav = panels.match(/export function SideNav[\s\S]*?\n\}/);
  assert.match(sideNav[0], /NAV\.map\(/, 'SideNav enumerates NAV rather than a hand-written list');
});

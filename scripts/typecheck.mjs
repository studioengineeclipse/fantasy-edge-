import { spawnSync } from 'node:child_process';

const projects = [
  'packages/contracts/tsconfig.json',
  'packages/sleeper/tsconfig.json',
  'packages/state/tsconfig.json',
  'web/tsconfig.json',
];
for (const project of projects) {
  const result = spawnSync('npx', ['tsc', '--noEmit', '-p', project], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`Typecheck FAILED: ${project}`);
    process.exit(result.status ?? 1);
  }
}
console.log(`Typecheck PASS: ${projects.length} projects`);

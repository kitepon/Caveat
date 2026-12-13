#!/usr/bin/env node
// Local `pnpm test`: diff-scoped via testgate by default; full suite with TESTGATE_FULL=1 or --full.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pnpm = fileURLToPath(new URL('./pnpm.mjs', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const full = process.env.TESTGATE_FULL === '1' || args.includes('--full');
const testgate = process.env.TESTGATE_BIN || '/srv/bellteam/shared/tools/testgate/current/bin/testgate.mjs';
const base = process.env.TESTGATE_BASE || 'origin/main';
const packages = ['packages/core', 'apps/cli', 'apps/mcp', 'apps/web'];

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: root, env: process.env });
  return result.status ?? 1;
}

// Without testgate (third-party checkout) keep the original recursive run.
if (full || !existsSync(testgate)) {
  process.exit(run(process.execPath, [pnpm, '-r', 'test']));
}

let status = 0;
for (const pkg of packages) {
  const code = run(process.execPath, [testgate, 'run', '--cwd', pkg, '--base', base, '--', process.execPath, pnpm, 'exec', 'vitest', 'run']);
  if (code !== 0) status = code;
}
process.exit(status);

#!/usr/bin/env node
// 製品CIの試験段。Linux・Windowsは全件、macOSはmac固有の試験だけ(PRODUCT_CI_MACOS_FULL=1で全件)。
// 共有のMacBook Air runnerでOS非依存の全件試験を繰り返さないため(testgate docs/ci-template.md)。
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MACOS_VITEST = {
  'packages/core': [
    'tests/managedMacProcessNative.test.ts',
    'tests/managedGlobalProcesses.test.ts',
    'tests/managedGlobalGuard.test.ts',
    'tests/managedGlobalPreservation.test.ts',
  ],
  'apps/cli': ['tests/smoke.test.ts', 'tests/hookCmd.test.ts', 'tests/codexHookInstall.test.ts'],
};
export const MACOS_NODE_TESTS = [
  'scripts/ci-toolchain.test.mjs',
  'scripts/cli-bootstrap.test.mjs',
  'scripts/process-command.test.mjs',
  'scripts/managed-native-hash-proof.test.mjs',
  'scripts/product-ci-tests.test.mjs',
];

const root = fileURLToPath(new URL('..', import.meta.url));

export function testSteps(platform = process.platform, env = process.env) {
  if (platform === 'darwin' && env.PRODUCT_CI_MACOS_FULL !== '1') {
    const vitest = fileURLToPath(new URL('../packages/core/tests/run.mjs', import.meta.url));
    return [
      ...Object.entries(MACOS_VITEST).map(([pkg, files]) => ({ args: [vitest, ...files], cwd: pkg })),
      { args: ['--test', ...MACOS_NODE_TESTS] },
    ];
  }
  const pnpm = (...args) => ({ args: ['scripts/pnpm.mjs', ...args] });
  return [pnpm('typecheck'), pnpm('check:release-smoke'), pnpm('test:claude-fresh-session-smoke'), pnpm('test', '--full')];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { args, cwd = '.' } of testSteps()) {
    console.log(`product-ci-tests: ${cwd} $ node ${args.join(' ')}`);
    const result = spawnSync(process.execPath, args, { cwd: `${root}/${cwd}`, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

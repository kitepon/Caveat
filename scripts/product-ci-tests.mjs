#!/usr/bin/env node
// 製品CIの試験段。Linux・Windowsは全件、macOSはmac固有の試験だけ(PRODUCT_CI_MACOS_FULL=1で全件)。
// 共有のMacBook Air runnerでOS非依存の全件試験を繰り返さないため(testgate docs/ci-template.md)。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// mac固有の試験一覧は .testgate-mac.json だけが持つ(CI受付の testgate check-mac-scope も同じ物を読む)。
export const MACOS_TESTS = JSON.parse(readFileSync(new URL('../.testgate-mac.json', import.meta.url), 'utf8')).tests;

/** packages/・apps/ の試験はそのpackageのvitest、scripts/*.test.mjs は node --test で流す。 */
export function macosSteps(tests = MACOS_TESTS) {
  const vitest = fileURLToPath(new URL('../packages/core/tests/run.mjs', import.meta.url));
  const byPackage = new Map();
  const nodeTests = [];
  for (const file of tests) {
    const match = /^((?:packages|apps)\/[^/]+)\/(.+\.test\.ts)$/.exec(file);
    if (match) byPackage.set(match[1], [...byPackage.get(match[1]) ?? [], match[2]]);
    else if (/^scripts\/.+\.test\.mjs$/.test(file)) nodeTests.push(file);
    else throw new Error(`.testgate-mac.json: no runner for ${file}`);
  }
  return [
    ...[...byPackage].map(([cwd, files]) => ({ args: [vitest, ...files], cwd })),
    ...(nodeTests.length ? [{ args: ['--test', ...nodeTests] }] : []),
  ];
}

export function testSteps(platform = process.platform, env = process.env) {
  if (platform === 'darwin' && env.PRODUCT_CI_MACOS_FULL !== '1') return macosSteps();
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

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { MACOS_TESTS, macosSteps, testSteps } from './product-ci-tests.mjs';

test('every listed macOS test file exists', () => {
  for (const file of MACOS_TESTS) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  const run = macosSteps().flatMap(({ args, cwd }) => args.slice(1).map(file => cwd ? `${cwd}/${file}` : file));
  assert.deepEqual(run.sort(), [...MACOS_TESTS].sort());
  assert.throws(() => macosSteps(['elsewhere/a.test.ts']), /no runner/);
});

test('only darwin without the override is narrowed', () => {
  const full = testSteps('linux', {});
  assert.deepEqual(full.map(step => step.args.slice(1).join(' ')),
    ['typecheck', 'check:release-smoke', 'test:claude-fresh-session-smoke', 'test --full']);
  assert.deepEqual(testSteps('win32', {}), full);
  assert.deepEqual(testSteps('darwin', { PRODUCT_CI_MACOS_FULL: '1' }), full);
  const narrow = testSteps('darwin', {});
  assert.notDeepEqual(narrow, full);
  assert.ok(!narrow.some(step => step.args.includes('typecheck') || step.args.includes('--full')));
});

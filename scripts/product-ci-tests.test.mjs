import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { MACOS_NODE_TESTS, MACOS_VITEST, testSteps } from './product-ci-tests.mjs';

test('every listed macOS test file exists', () => {
  const files = [...MACOS_NODE_TESTS, ...Object.entries(MACOS_VITEST).flatMap(([pkg, list]) => list.map(file => `${pkg}/${file}`))];
  for (const file of files) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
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

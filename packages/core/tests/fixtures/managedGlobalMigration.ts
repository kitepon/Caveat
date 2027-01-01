import { afterEach, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, statSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { recoverGlobalMigration } from '../../src/managedGlobalRecoveryExecution.js';
import { planGlobalRecoveryWithCollector } from '../../src/managedGlobalRecoveryChain.js';
import { parseGlobalMutationJournal } from '../../src/managedGlobalJournal.js';
import { bindGlobalAdmission, bindGlobalMigration } from '../../src/managedGlobalMigration.js';
import { stageManagedDeployment, activateManagedDeployment, managedDeploymentPaths } from '../../src/managedDeployment.js';
import { isWindows } from '../../src/platform.js';
import { runWindowsAclPrivateTree } from '../../src/privateWindowsAcl.js';
import type { NativeProcessTables } from '../../src/managedProcessNative.js';
import { inspectGlobalMigrationRecovery } from '../../src/managedGlobalRecovery.js';
import { prepareGlobalShellInstallation } from '../../src/managedGlobalShell.js';
import { runOwnedGlobalNpm } from '../../src/managedGlobalNpm.js';

export const roots: string[] = [];
export let activeNpm = '/unselected/npm/bin/npm-cli.js';
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true }); });
export const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function tables(writer = false): NativeProcessTables {
  const stat = statSync(process.execPath, { bigint: true }), executable = { path: realpathSync(process.execPath), dev: String(stat.dev), ino: String(stat.ino) };
  const self = { pid: process.pid, ppid: process.ppid, birth: 'fixture-birth', uid: 1000, executable, argv: [process.execPath, 'fixture-managed-entry'], state: 'S' };
  const rows = writer ? [self, { ...self, pid: process.pid + 123, birth: 'fixture-other', executable: null, argv: ['node', activeNpm, 'uninstall', '-g', 'caveat-cli'] }] : [self];
  return { before: rows, after: structuredClone(rows), errors: [], selfPid: process.pid, selfExecutable: executable, caseInsensitive: isWindows() };
}
export function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'caveat-migration-'))); roots.push(root);
  const profile = join(root, 'profile'), prefix = join(root, 'prefix'), globalRoot = isWindows() ? join(prefix, 'node_modules') : join(prefix, 'lib/node_modules');
  const binDirectory = isWindows() ? prefix : join(prefix, 'bin'), packageRoot = join(globalRoot, 'caveat-cli');
  mkdirSync(profile, { mode: 0o700 }); mkdirSync(join(packageRoot, 'dist'), { recursive: true, mode: 0o700 }); mkdirSync(binDirectory, { recursive: true, mode: 0o700 });
  mkdirSync(join(globalRoot, 'other'), { mode: 0o700 }); writeFileSync(join(globalRoot, 'other/index.js'), 'other global remains', { mode: 0o600 });
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: 'caveat-cli', version: '0.9.0', bin: { caveat: 'dist/caveat.js' } }), { mode: 0o600 });
  writeFileSync(join(packageRoot, 'dist/caveat.js'), '#!/usr/bin/env node\n', { mode: 0o700 });
  for (const name of isWindows() ? ['caveat', 'caveat.cmd', 'caveat.ps1'] : ['caveat']) writeFileSync(join(binDirectory, name), 'fixture old wrapper', { mode: 0o700 });
  const source = join(root, 'managed-source'); mkdirSync(join(source, 'dist'), { recursive: true, mode: 0o700 });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'caveat-cli', version: '1.0.0', bin: { caveat: 'dist/caveat.js' } }), { mode: 0o600 });
  for (const name of ['caveat.js', 'stable-entry.mjs', 'managed-deployment.js']) writeFileSync(join(source, 'dist', name), '// managed fixture ' + name + '\n', { mode: 0o600 });
  const npmAlias = join(root, 'npm/bin/npm-cli.js'); activeNpm = npmAlias; mkdirSync(dirname(npmAlias), { recursive: true, mode: 0o700 });
  writeFileSync(npmAlias, 'Fixture source; never execute this as npm.', { mode: 0o600 }); writeFileSync(join(root, 'npm/package.json'), JSON.stringify({ name: 'npm', version: '11.0.0' }), { mode: 0o600 });
  const config = join(profile, 'config.json'); writeFileSync(config, '{"unchanged":true}\n', { mode: 0o600 });
  if (isWindows()) runWindowsAclPrivateTree(root);
  const options = { userHome: profile }, staged = stageManagedDeployment(source, options); activateManagedDeployment(staged.release, options);
  const paths = managedDeploymentPaths(profile);
  const input = { binDirectory, snapshot: { packageRoot, globalRoot, expectedPackageVersion: '0.9.0', node: process.execPath, nodeVersion: process.version,
    npmAlias, pointer: paths.pointer, expectedRelease: staged.release, protectedFiles: [paths.pointer, config], pins: [paths.pointer, config].map(file => ({ file, sha256: sha(readFileSync(file)) })) } };
  return { root, profile, prefix, globalRoot, packageRoot, binDirectory, paths, config, input };
}
export async function removeFixtureWorking(session: Awaited<ReturnType<typeof bindGlobalMigration>>) {
  expect((await session.engine.preserveAll()).status).toBe('preserved');
  expect((await session.engine.createWorkingCopies()).status).toBe('working');
  const paths = session.engine.manifest().objects.map(row => join(row.directory, row.name));
  const result = await session.engine.uninstallWorking(() => runOwnedGlobalNpm(process.execPath,
    ['-e', "for(const file of process.argv.slice(1))require('node:fs').rmSync(file,{recursive:true})", ...paths],
    session.runDirectory, {}, () => {}));
  expect(result.status).toBe('removed');
}
export function fixtureCoordinatorAdmission(admission: Awaited<ReturnType<typeof bindGlobalAdmission>>) {
  return { ...admission, async prepare(digest: string) {
    const session = await admission.prepare(digest);
    return { ...session, uninstall: (emit = () => {}) => session.engine.uninstallWorking(() => runOwnedGlobalNpm(process.execPath,
      ['-e', "for(const file of process.argv.slice(1))require('node:fs').rmSync(file,{recursive:true})", ...session.engine.manifest().objects.map(row => join(row.directory, row.name))],
      session.runDirectory, {}, emit, 5000)) };
  } };
}
export async function recoveryFixture(mode: 'backup' | 'working' | 'installed' | 'partial' | 'failed-known' = 'installed', setup: (f: ReturnType<typeof fixture>) => void = () => {}) {
  const f = fixture(), original = statSync(join(f.packageRoot, 'package.json')).ino, oldLeaf = readFileSync(join(f.binDirectory, 'caveat'));
  setup(f); const session = await bindGlobalMigration(f.input, () => {}, async () => tables());
  try {
    if (mode === 'failed-known') {
      expect((await session.engine.preserveAll()).status).toBe('preserved'); expect((await session.engine.createWorkingCopies()).status).toBe('working');
      const after = await session.engine.uninstallWorking(() => runOwnedGlobalNpm(process.execPath, ['-e', "require('node:fs').rmSync(require('node:path').join(process.argv[1],'dist/caveat.js'));process.exit(7)", f.packageRoot], session.runDirectory, {}, () => {}));
      expect(after.status).toBe('failed-known');
    } else if (mode === 'partial') {
      await removeFixtureWorking(session); let calls = 0;
      const shell = prepareGlobalShellInstallation(session.guard, session.journal, session.engine, session.runDirectory, f.paths.root, session.plan.shellPlan,
        async () => { if (++calls === session.plan.shellPlan.files.length * 2 + 1) throw Error('fixture before manifest'); await session.engine.verifyCurrent(); }, session.plan.baseline.node);
      expect((await shell.install()).status).toBe('stopped');
    } else if (mode === 'installed') { await removeFixtureWorking(session); expect((await session.shell.install()).status).toBe('installed'); session.journal.complete('a'.repeat(64)); }
    else { expect((await session.engine.preserveAll()).status).toBe('preserved'); if (mode === 'working') expect((await session.engine.createWorkingCopies()).status).toBe('working'); }
  } finally { session.close(); }
  const inspected = await inspectGlobalMigrationRecovery(session.runDirectory, session.planSha256);
  expect(inspected).toMatchObject({ status: 'observed', reason: 'recorded_state_matches' });
  assertRecoveryEvidence(inspected);
  const evidence = readdirSync(session.runDirectory).filter(name => /^(plan\.json|journal\.jsonl|originals-|state-|installer-lock\.json|user\.npmrc|global\.npmrc)/.test(name))
    .map(name => ({ name, bytes: readFileSync(join(session.runDirectory, name)) }));
  return { f, session, original, oldLeaf, evidenceSha256: inspected.evidenceSha256, unchanged() { for (const row of evidence) expect(readFileSync(join(session.runDirectory, row.name))).toEqual(row.bytes); } };
}
export function assertRecoveryEvidence(value: unknown): asserts value is { evidenceSha256: string } {
  expect(value).toHaveProperty('evidenceSha256');
}
export async function partialRecovery(mode: Parameters<typeof recoveryFixture>[0] = 'backup', stopPhase = 'restore-package') {
  const r = await recoveryFixture(mode); let blocked = false;
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.phase === stopPhase && event.event === 'completed') blocked = true;
  }, async () => tables(blocked));
  expect(result.status).toBe('unknown'); const attempt = join(r.f.paths.root, result.runId!);
  const journal = parseGlobalMutationJournal(readFileSync(join(attempt, 'journal.jsonl')), r.session.planSha256); expect(journal.status).toBe('ready');
  return { ...r, attempt, journal };
}
export function savedRecoveryFiles(directory: string) {
  const files = readdirSync(directory).filter(name => /^(source\.json|journal\.jsonl|state-|installer-lock\.json)/.test(name))
    .map(name => ({ name, bytes: readFileSync(join(directory, name)) }));
  return () => { for (const row of files) expect(readFileSync(join(directory, row.name))).toEqual(row.bytes); };
}
export async function freshRecoveryPlan(r: Awaited<ReturnType<typeof partialRecovery>>) {
  const before = readdirSync(r.f.paths.root), unchanged = savedRecoveryFiles(r.attempt);
  const plan = await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables());
  expect(plan, JSON.stringify(plan)).toMatchObject({ status: 'ready', currentObjects: 'confirmed', executionPermission: false, filesystemWrites: 0 });
  assertRecoveryEvidence(plan); expect(readdirSync(r.f.paths.root)).toEqual(before); unchanged(); r.unchanged(); return plan;
}

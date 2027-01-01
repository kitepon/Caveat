import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, realpathSync, statSync, rmSync, readdirSync, existsSync, truncateSync, openSync, writeSync, closeSync } from 'node:fs';
import { join, dirname, basename, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { recoverGlobalMigration } from '../src/managedGlobalRecoveryExecution.js';
import { planGlobalRecoveryWithCollector } from '../src/managedGlobalRecoveryChain.js';
import { bindGlobalAdmission, bindGlobalMigration } from '../src/managedGlobalMigration.js';
import { stageManagedDeployment } from '../src/managedDeployment.js';
import { globalNpmEnvironment, globalNpmLayout, isWindows } from '../src/platform.js';
import { bindGlobalRecoveryProtected, globalRecoveryGuardPaths } from '../src/managedGlobalRecovery.js';
import { openGlobalPathGuard } from '../src/managedGlobalGuard.js';
import { digestOtherGlobals, changedOtherGlobals, snapshotGlobalTree } from '../src/managedGlobalSnapshot.js';
import { prepareGlobalShellInstallation } from '../src/managedGlobalShell.js';
import { runOwnedGlobalNpm, globalUninstallArguments } from '../src/managedGlobalNpm.js';
import { roots, tables, fixture, removeFixtureWorking } from './fixtures/managedGlobalMigration.js';

describe('product global migration caller', () => {
  // Bound check, not a benchmark: 20000 file creations plus metadata scans took 71s on an 8-logical-CPU Windows runner slice.
  it('persists a bounded plan and prepares with unrelated metadata exceeding 16 MiB', { timeout: 180000 }, async () => {
    const f = fixture();
    let directory = join(f.globalRoot, 'other');
    // Stay below macOS PATH_MAX while retaining a real metadata set larger than 16 MiB.
    for (let i = 0; i < 3; i++) { directory = join(directory, 'd'.repeat(180)); mkdirSync(directory); }
    for (let i = 0; i < 20000; i++) writeFileSync(join(directory, 'file-' + String(i).padStart(5, '0') + '-'.repeat(180)), '');
    const rows = snapshotGlobalTree(f.globalRoot, { observeOnly: true, skip: ['caveat-cli', '.package-lock.json'], metadataOnly: true }).filter(row => row.relativePath);
    expect(Buffer.byteLength(JSON.stringify(rows))).toBeGreaterThan(16 * 1024 * 1024);
    const admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    try {
      expect(Buffer.byteLength(JSON.stringify(admission.plan))).toBeLessThan(16 * 1024 * 1024);
      const prepared = await admission.prepare(admission.planSha256);
      expect(statSync(join(prepared.runDirectory, 'plan.json')).size).toBeLessThan(16 * 1024 * 1024);
    } finally { admission.close(); }
  });
  it('normalizes digest order, supports old evidence and names a changed package', () => {
    const root = mkdtempSync(join(tmpdir(), 'caveat-digest-')); roots.push(root);
    writeFileSync(join(root, 'index.js'), 'other global remains');
    const rows = snapshotGlobalTree(root, { observeOnly: true, metadataOnly: true });
    const before = digestOtherGlobals(rows), changed = structuredClone(rows); changed[1]!.mtimeNs += '1';
    expect(digestOtherGlobals([...rows].reverse())).toEqual(before);
    expect(changedOtherGlobals(before, rows)).toEqual([]);
    expect(changedOtherGlobals(digestOtherGlobals(changed), before)).toEqual([{ package: 'index.js', reason: 'other_global_changed' }]);
  });
  it.each(['migration', 'recovery'] as const)('observes large unrelated globals during %s without broadening retained trees', { timeout: 60000 }, async mode => {
    const f = fixture(), file = join(f.globalRoot, 'other/index.js');
    truncateSync(file, 129 * 1024 * 1024);
    expect(() => snapshotGlobalTree(join(f.globalRoot, 'other'))).toThrow('tree_byte_bound');
    const admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    let guard: Awaited<ReturnType<typeof openGlobalPathGuard>> | undefined;
    let recoveryObserve: (() => ReturnType<ReturnType<typeof bindGlobalRecoveryProtected>['observe']>) | undefined;
    try {
      expect(existsSync(f.paths.lock)).toBe(false);
      expect(admission.plan.baseline.otherGlobals.packages.find(row => row.name === 'other')).toMatchObject({ entries: 2, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
      expect(JSON.stringify(admission.plan.baseline.otherGlobals)).not.toContain('index.js');
      await admission.verify();
      let verify = admission.verify;
      if (mode === 'recovery') {
        // Recovery starts after migration releases its native mutation pins.
        admission.close();
        guard = await openGlobalPathGuard(globalRecoveryGuardPaths(admission.plan, f.paths.root));
        const protectedState = bindGlobalRecoveryProtected(admission.plan, guard);
        recoveryObserve = protectedState.observe;
        expect(recoveryObserve().find(row => row.step === 'other-globals')).toMatchObject({ state: 'known' });
        verify = async () => { protectedState.verify(); };
      }
      await verify();
      const before = statSync(file), fd = openSync(file, 'r+');
      try { writeSync(fd, Buffer.from('changed'), 0, 7, 128 * 1024 * 1024); } finally { closeSync(fd); }
      expect(statSync(file).size).toBe(before.size);
      await expect(verify()).rejects.toThrow(mode === 'migration' ? 'global_migration_other_globals_changed' : 'global_recovery_protected_state_changed');
      if (mode === 'migration') await expect(verify()).rejects.toMatchObject({ diagnostic: { records: [{ package: 'other', reason: 'other_global_changed' }] } });
      else expect(recoveryObserve!().find(row => row.step === 'other-globals')).toMatchObject({ state: 'unknown', records: [{ package: 'other', reason: 'other_global_changed' }] });
    } finally { try { guard?.close(); } finally { admission.close(); } }
  });
  it('connects fresh baseline checks to original preservation, working copies and exact restoration', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    const pointer = readFileSync(f.paths.pointer), config = readFileSync(f.config);
    try {
      expect(existsSync(f.paths.lock)).toBe(true);
      expect(() => stageManagedDeployment(join(f.root, 'managed-source'), { userHome: f.profile })).toThrow('installer_busy');
      expect(session.runDirectory.startsWith(f.paths.root)).toBe(true); expect(session.engine.manifest().objects).toHaveLength(isWindows() ? 4 : 2);
      expect((await session.engine.preserveAll()).status).toBe('preserved'); expect((await session.engine.createWorkingCopies()).status).toBe('working');
      await session.verify();
      for (const row of session.engine.manifest().objects) { expect((await session.engine.quarantineWorking(row.step)).status).toBe('confirmed'); expect((await session.engine.restoreKnown(row.step)).status).toBe('confirmed'); }
      expect(readFileSync(f.paths.pointer)).toEqual(pointer); expect(readFileSync(f.config)).toEqual(config);
    } finally { session.close(); }
    expect(existsSync(f.paths.lock)).toBe(false); expect(existsSync(join(session.runDirectory, 'installer-lock.json'))).toBe(true);
  });
  it('rejects readable npm writers before creating run state or moving originals', { timeout: 60000 }, async () => {
    const f = fixture(), before = readdirSync(f.paths.root);
    await expect(bindGlobalMigration(f.input, () => {}, async () => tables(true))).rejects.toThrow('process_preflight_stopped');
    expect(readdirSync(f.paths.root)).toEqual(before); expect(existsSync(f.packageRoot)).toBe(true);
  });
  it('keeps an existing installer lock untouched before creating a run', { timeout: 60000 }, async () => {
    const f = fixture(), bytes = Buffer.from('{"schema":1,"pid":1,"startedAt":"2026-01-01T00:00:00Z"}\n'); writeFileSync(f.paths.lock, bytes, { mode: 0o600 });
    const before = readdirSync(f.paths.root);
    await expect(bindGlobalMigration(f.input, () => {}, async () => tables())).rejects.toThrow('installer_busy');
    expect(readFileSync(f.paths.lock)).toEqual(bytes); expect(readdirSync(f.paths.root)).toEqual(before);
  });
  it('rechecks process status before the first original move', { timeout: 60000 }, async () => {
    const f = fixture(); let blocked = false; const session = await bindGlobalMigration(f.input, () => {}, async () => tables(blocked)); blocked = true;
    try { expect((await session.engine.preserveAll()).status).toBe('stopped'); expect(session.journal.read().records).toHaveLength(0); expect(existsSync(f.packageRoot)).toBe(true); }
    finally { session.close(); }
  });
  it('stops on changed other-global content instead of mutating the target', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { writeFileSync(join(f.globalRoot, 'other/index.js'), 'external update'); expect((await session.engine.preserveAll()).status).toBe('stopped'); expect(session.journal.read().records).toHaveLength(0); }
    finally { session.close(); }
  });
  it('keeps actual npm global uninstall within an isolated prefix and preserves the original and managed deployment', { timeout: 120000 }, async () => {
    const f = fixture();
    const bundled = isWindows() ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : join(dirname(dirname(process.execPath)), 'lib/node_modules/npm/bin/npm-cli.js');
    let npm = bundled;
    if (!existsSync(npm)) {
      const installed = (process.env.PATH ?? '').split(delimiter).map(directory => join(directory, 'npm')).filter(file => existsSync(file)).map(file => realpathSync(file));
      npm = installed.find(file => basename(file) === 'npm-cli.js') ?? bundled;
    }
    expect(existsSync(npm), 'the integration fixture requires the installed npm CLI').toBe(true);
    const privateNpm = join(f.root, 'ordinary-npm'); cpSync(dirname(dirname(npm)), privateNpm, { recursive: true }); npm = join(privateNpm, 'bin/npm-cli.js');
    const control = join(f.root, 'npm-control'); mkdirSync(control, { mode: 0o700 });
    const userConfig = join(control, 'user.npmrc'), globalConfig = join(control, 'global.npmrc'); writeFileSync(userConfig, '\n', { mode: 0o600 }); writeFileSync(globalConfig, '\n', { mode: 0o600 });
    const packageSource = join(f.root, 'legacy-source'); mkdirSync(join(packageSource, 'dist'), { recursive: true, mode: 0o700 });
    writeFileSync(join(packageSource, 'package.json'), JSON.stringify({ name: 'caveat-cli', version: '0.9.0', bin: { caveat: 'dist/caveat.js' }, scripts: { preuninstall: 'node -e "process.exit(77)"' } }), { mode: 0o600 });
    writeFileSync(join(packageSource, 'dist/caveat.js'), '#!/usr/bin/env node\nprocess.exit(0);\n', { mode: 0o700 });
    rmSync(f.packageRoot, { recursive: true }); for (const name of isWindows() ? ['caveat', 'caveat.cmd', 'caveat.ps1'] : ['caveat']) rmSync(join(f.binDirectory, name));
    const env = globalNpmEnvironment(process.execPath, control), common = ['--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--userconfig', userConfig, '--globalconfig', globalConfig, '--cache', join(control, 'cache')];
    const pack = spawnSync(process.execPath, [npm, 'pack', packageSource, '--pack-destination', control, ...common], { cwd: control, env, encoding: 'utf8', timeout: 60000 });
    expect(pack.status, pack.stderr).toBe(0);
    const install = spawnSync(process.execPath, [npm, 'install', '--global', '--prefix', f.prefix, join(control, 'caveat-cli-0.9.0.tgz'), ...common], { cwd: control, env, encoding: 'utf8', timeout: 60000 });
    expect(install.status, install.stderr).toBe(0); f.input.snapshot.npmAlias = npm;
    const before = readFileSync(join(f.packageRoot, 'package.json')), pointer = readFileSync(f.paths.pointer);
    const session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      expect((await session.engine.preserveAll()).status).toBe('preserved'); expect((await session.engine.createWorkingCopies()).status).toBe('working');
      const events: string[] = [], result = await session.uninstall(event => events.push(event.event));
      expect(result.status, JSON.stringify(result)).toBe('removed'); expect(events).toEqual(['issued', 'started', 'exit', 'close']);
      expect(existsSync(f.packageRoot)).toBe(false); expect(readFileSync(join(session.runDirectory, 'original-package/package.json'))).toEqual(before);
      for (const row of session.engine.manifest().objects) { if (row.working?.status === 'after-known') expect((await session.engine.quarantineWorking(row.step)).status).toBe('confirmed'); expect((await session.engine.restoreKnown(row.step)).status).toBe('confirmed'); }
      expect(readFileSync(join(f.packageRoot, 'package.json'))).toEqual(before); expect(readFileSync(f.paths.pointer)).toEqual(pointer);
    } finally { session.close(); }
  });
});
it('stops after a newly observed bound consumer without poisoning the confirmed package-retain journal', { timeout: 120000 }, async () => {
  const f = fixture(); let session: Awaited<ReturnType<typeof bindGlobalMigration>> | undefined;
  const collect = async () => {
    const value = tables();
    if (session?.engine.manifest().objects[0]?.state === 'preserved') {
      const row = { ...value.before[0]!, pid: process.pid + 123, birth: 'new-consumer', argv: [process.execPath, join(f.packageRoot, 'dist/caveat.js')] };
      value.before.push(row); value.after.push(structuredClone(row));
    }
    return value;
  };
  session = await bindGlobalMigration(f.input, () => {}, collect);
  const run = session.runDirectory, digest = session.planSha256;
  try {
    const stopped = await session.engine.preserveAll();
    expect(stopped).toMatchObject({ status: 'stopped', recovery: 'fresh-known-only-plan-required' });
    expect(session.journal.read()).toMatchObject({ status: 'ready', records: [{ kind: 'intent' }, { kind: 'result', outcome: 'confirmed' }] });
  } finally { session.close(); }
  const fresh = await planGlobalRecoveryWithCollector(run, digest, async () => tables());
  expect(fresh.status).toBe('ready');
  expect((await recoverGlobalMigration(run, digest, fresh.evidenceSha256!, () => {}, async () => tables())).status).toBe('restored');
  expect(existsSync(f.packageRoot)).toBe(true);
});
describe('owned npm child protocol', () => {
  it('binds only caveat-cli, fixed prefix, private npm config and no lifecycle/network operation', () => {
    const command = { node: '/node', script: '/npm/bin/npm-cli.js', prefix: '/prefix', runDirectory: '/run', userConfig: '/run/user', globalConfig: '/run/global' };
    const args = globalUninstallArguments(command); expect(args.at(-1)).toBe('caveat-cli'); expect(args).toContain('--ignore-scripts'); expect(args).toContain('--offline');
    expect(globalNpmEnvironment('/node', '/run').NODE_OPTIONS).toBeUndefined(); expect(globalNpmLayout(isWindows() ? 'C:/prefix/node_modules' : '/prefix/lib/node_modules').prefix).toContain('prefix');
  });
  it('observes started, exit and close separately without returning child output', async () => {
    const events: string[] = [], receipt = await runOwnedGlobalNpm(process.execPath, ['-e', "process.stdout.write('fixture-private-output')"], tmpdir(), {}, event => events.push(event.event));
    expect(receipt.status).toBe('completed'); expect(receipt.exitObserved).toBe(true); expect(receipt.closeObserved).toBe(true); expect(events).toEqual(['issued', 'started', 'exit', 'close']);
    expect(JSON.stringify(receipt)).not.toContain('fixture-private-output');
  });
  it('stops its owned child if durable progress observation fails', async () => {
    const receipt = await runOwnedGlobalNpm(process.execPath, ['-e', 'setInterval(()=>{},1000)'], tmpdir(), {}, event => { if (event.event === 'started') throw Error('receipt sink unavailable'); }, 5000);
    expect(receipt.status).toBe('unknown'); expect(receipt.reason).toBe('global_npm_receipt_failed'); expect(receipt.terminationRequested).toBe(true);
  });
  it('retains nonzero and timeout as unknown and terminates only the owned child once', async () => {
    const failed = await runOwnedGlobalNpm(process.execPath, ['-e', 'process.exit(7)'], tmpdir(), {}, () => {});
    expect(failed.status).toBe('unknown'); expect(failed.exitCode).toBe(7); expect(failed.closeObserved).toBe(true);
    const timeout = await runOwnedGlobalNpm(process.execPath, ['-e', 'setInterval(()=>{},1000)'], tmpdir(), {}, () => {}, 100);
    expect(timeout.status).toBe('unknown'); expect(timeout.terminationRequested).toBe(true); expect(timeout.reason).toBe('global_npm_timeout');
  });
});
describe('product-owned shell publication and known-only rollback', () => {
  it('publishes all generated leaves and a native manifest, then quarantines them before restoring originals', { timeout: 120000 }, async () => {
    const f = fixture(), before = statSync(join(f.binDirectory, 'caveat')).ino, session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      await removeFixtureWorking(session);
      expect((await session.shell.install()).status).toBe('installed'); expect(session.shell.status().status).toBe('ready');
      for (const row of session.plan.shellPlan.files) expect(readFileSync(row.path, 'utf8')).toBe(row.content);
      expect(statSync(join(f.binDirectory, 'caveat')).ino).not.toBe(before);
      expect(JSON.parse(readFileSync(join(f.paths.root, 'shell/manifest.json'), 'utf8'))).toMatchObject({ schema: 'caveat.managed_shell.v2', registrationNode: 'node' });
      await session.verify(); expect((await session.shell.quarantineKnown()).status).toBe('quarantined');
      for (const row of session.engine.manifest().objects) expect((await session.engine.restoreKnown(row.step)).status).toBe('confirmed');
      expect(readFileSync(join(f.binDirectory, 'caveat'), 'utf8')).toBe('fixture old wrapper'); expect(statSync(join(f.binDirectory, 'caveat')).ino).toBe(before);
      expect(existsSync(join(f.paths.root, 'shell'))).toBe(false); expect(existsSync(join(session.runDirectory, 'used-generated-shell/manifest.json'))).toBe(true);
    } finally { session.close(); }
  });
  it('binds originally absent leaves to only its own new objects and restores the original absence', { timeout: 120000 }, async () => {
    const f = fixture(); for (const name of isWindows() ? ['caveat', 'caveat.cmd', 'caveat.ps1'] : ['caveat']) rmSync(join(f.binDirectory, name));
    const session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      await removeFixtureWorking(session); expect((await session.shell.install()).status).toBe('installed'); await session.verify();
      expect((await session.shell.quarantineKnown()).status).toBe('quarantined');
      for (const row of session.engine.manifest().objects) expect((await session.engine.restoreKnown(row.step)).status).toBe('confirmed');
      expect(existsSync(join(f.binDirectory, 'caveat'))).toBe(false);
      writeFileSync(join(f.binDirectory, 'caveat'), 'new foreign wrapper'); await expect(session.verify()).rejects.toThrow('global_migration_absent_leaf_appeared');
    } finally { session.close(); }
  });
  it('retains known partial publication when preflight stops before the manifest and permits only a fresh known quarantine', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables()); let calls = 0;
    try {
      await removeFixtureWorking(session);
      const shell = prepareGlobalShellInstallation(session.guard, session.journal, session.engine, session.runDirectory, f.paths.root, session.plan.shellPlan,
        async () => { if (++calls === session.plan.shellPlan.files.length * 2 + 1) throw Error('fixture stopped before manifest'); await session.engine.verifyCurrent(); }, session.plan.baseline.node);
      expect((await shell.install()).status).toBe('stopped'); expect(session.journal.read().status).toBe('ready');
      expect(shell.snapshot().files.every(row => row.status === 'installed')).toBe(true); expect(existsSync(join(f.paths.root, 'shell'))).toBe(false);
      expect((await shell.quarantineKnown()).status).toBe('quarantined');
      for (const row of session.engine.manifest().objects) expect((await session.engine.restoreKnown(row.step)).status).toBe('confirmed');
    } finally { session.close(); }
  });
  it('keeps an uncertain post-rename leaf and exact observations without replaying or overwriting it', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      await removeFixtureWorking(session); const move = session.guard.moveTreeNoReplace; let calls = 0;
      session.guard.moveTreeNoReplace = (...args) => { const result = move(...args); if (++calls === 1) throw Error('fixture lost publication receipt'); return result; };
      expect((await session.shell.install()).status).toBe('unknown'); expect(session.journal.read().status).toBe('unknown');
      expect(readFileSync(join(f.binDirectory, 'caveat'), 'utf8')).toBe(session.plan.shellPlan.files[0]!.content);
      const last = session.journal.read().records.at(-1)!;
      const state = JSON.parse(readFileSync(join(session.runDirectory, 'state-' + session.journal.read().header.runId + '-' + last.sequence + '.json'), 'utf8'));
      expect(state.result.observations).toMatchObject({ destination: { state: 'present' }, stage: { state: 'absent' } });
      await expect(session.shell.quarantineKnown()).rejects.toThrow('uncertain_or_interrupted'); expect(calls).toBe(1);
      expect((await session.engine.restoreKnown('package')).status).toBe('stopped'); expect(existsSync(f.packageRoot)).toBe(false); expect(session.shell.status().status).toBe('unknown');
    } finally { session.close(); }
  });
  it('refuses an existing shell ownership directory before any private run is created', { timeout: 60000 }, async () => {
    const f = fixture(); mkdirSync(join(f.paths.root, 'shell')); writeFileSync(join(f.paths.root, 'shell/keep'), 'existing product state');
    const before = readdirSync(f.paths.root);
    await expect(bindGlobalMigration(f.input, () => {}, async () => tables())).rejects.toThrow('shell_already_installed');
    expect(readdirSync(f.paths.root)).toEqual(before); expect(readFileSync(join(f.paths.root, 'shell/keep'), 'utf8')).toBe('existing product state');
  });
});

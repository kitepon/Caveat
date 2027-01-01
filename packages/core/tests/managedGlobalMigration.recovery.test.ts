import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, chmodSync, appendFileSync, symlinkSync, renameSync, statSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { recoverGlobalMigration, inspectGlobalRecoveryAttempt } from '../src/managedGlobalRecoveryExecution.js';
import { recoveryModelFromMigration } from '../src/managedGlobalRecoveryModel.js';
import { planGlobalRecoveryWithCollector } from '../src/managedGlobalRecoveryChain.js';
import { globalRecoveryConfigPaths } from '../src/managedGlobalRecoveryConfig.js';
import { parseGlobalMutationJournal } from '../src/managedGlobalJournal.js';
import { coordinateGlobalMigration } from '../src/managedGlobalCoordinator.js';
import { managedShellStatusCurrent } from '../src/managedGlobalShellStatus.js';
import { bindGlobalAdmission } from '../src/managedGlobalMigration.js';
import { stageManagedDeployment, activateManagedDeployment } from '../src/managedDeployment.js';
import { isWindows } from '../src/platform.js';
import { runWindowsAclPrivateTree } from '../src/privateWindowsAcl.js';
import { withGlobalMigrationEvidence } from '../src/managedGlobalRecovery.js';
import { snapshotGlobalTree } from '../src/managedGlobalSnapshot.js';
import { sha, tables, fixture, fixtureCoordinatorAdmission, recoveryFixture, partialRecovery, savedRecoveryFiles, freshRecoveryPlan } from './fixtures/managedGlobalMigration.js';

describe('coordinator readback changes after close', () => {
  for (const change of ['pointer', 'original', 'journal', 'journal-checkpoint'] as const) it('refuses a ready but changed ' + change, { timeout: 120000 }, async () => {
    const f = fixture();
    const admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    const result = await coordinateGlobalMigration(f.input, admission.planSha256, event => {
      if (event.phase !== 'readback' || event.event !== (change === 'pointer' ? 'persisted-verified' : 'issued')) return;
      if (change === 'pointer') {
        const source = join(f.root, 'managed-source'); writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'caveat-cli', version: '1.0.1', bin: { caveat: 'dist/caveat.js' } }));
        const staged = stageManagedDeployment(source, { userHome: f.profile }); activateManagedDeployment(staged.release, { userHome: f.profile });
      } else if (change === 'journal-checkpoint') {
        const file = join(f.paths.root, event.runId!, 'journal.jsonl'), lines = readFileSync(file, 'utf8').trimEnd().split('\n'), completion = JSON.parse(lines.at(-1)!);
        completion.stateSha256 = '1'.repeat(64); lines[lines.length - 1] = JSON.stringify(completion); writeFileSync(file, lines.join('\n') + '\n');
      } else if (change === 'journal') {
        const file = join(f.paths.root, event.runId!, 'journal.jsonl'), header = readFileSync(file, 'utf8').split('\n')[0]!;
        writeFileSync(file, header + '\n' + JSON.stringify({ sequence: 1, previousSha256: sha(Buffer.from(header + '\n')), kind: 'complete', stateSha256: '0'.repeat(64) }) + '\n');
      } else if (change === 'original') {
        appendFileSync(join(f.paths.root, event.runId!, 'original-package/package.json'), '\n');
      }
    }, async () => fixtureCoordinatorAdmission(admission));
    expect(await managedShellStatusCurrent({ userHome: f.profile })).toMatchObject({ status: 'ready', ...(change === 'pointer' ? { deployment: { version: '1.0.1' } } : {}) });
    expect(result).toMatchObject({ status: 'unknown', phase: 'readback' }); expect(existsSync(f.paths.lock)).toBe(false);
  });
});
describe('built product global CLI', () => {
  it.skipIf(isWindows()).each(['global-plan', 'global-migrate'])('prints actionable parent diagnostics for %s without writes', { timeout: 60000 }, mode => {
    const f = fixture(); chmodSync(f.prefix, 0o777); const before = readdirSync(f.paths.root);
    const args = ['deployment', mode, '--global-root', f.globalRoot, '--npm-cli', f.input.snapshot.npmAlias, '--json'];
    if (mode === 'global-migrate') args.push('--expected-plan-sha256', '0'.repeat(64));
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../../apps/cli/dist/caveat.js', import.meta.url)), ...args],
      { env: { ...process.env, HOME: f.profile, USERPROFILE: f.profile, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', GROK_HOME: '', CURSOR_HOME: '' }, encoding: 'utf8', timeout: 60000 });
    expect(cli.status, cli.stderr).toBe(1);
    const result = JSON.parse(cli.stdout.trim().split('\n').at(-1)!);
    expect(result).toMatchObject({ status: 'stopped', reason: 'global_guard_writable_parent', filesystemWrites: 0, existingProcessOperations: 0,
      diagnostic: { path: f.prefix, mode: '0777', uid: String(process.getuid!()), gid: String(statSync(f.prefix).gid), remedy: expect.stringContaining('chmod o-w') } });
    expect(result.errorSha256).toMatch(/^[a-f0-9]{64}$/); expect(readdirSync(f.paths.root)).toEqual(before);
  });
  it('derives protected settings and accepts a real normal table without private run writes', { timeout: 120000 }, async () => {
    const f = fixture(), { globalMigrationInput } = await import('../../../apps/cli/src/commands/globalMigration.js');
    const options = { globalRoot: f.globalRoot, npmCli: f.input.snapshot.npmAlias };
    const selected = globalMigrationInput(options, f.profile, {});
    expect(selected.snapshot.protectedFiles).toEqual([f.paths.pointer]); expect(selected.protectedAbsent).toHaveLength(8);
    const settings = join(f.profile, '.claude.json'); writeFileSync(settings, '{"mcpServers":{}}\n', { mode: 0o600 });
    const next = globalMigrationInput(options, f.profile, {});
    expect(next.snapshot.protectedFiles).toEqual([f.paths.pointer, settings]); expect(next.protectedAbsent).toHaveLength(7);
    const before = readdirSync(f.paths.root), npmBefore = readFileSync(options.npmCli);
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../../apps/cli/dist/caveat.js', import.meta.url)), 'deployment', 'global-plan', '--global-root', options.globalRoot, '--npm-cli', options.npmCli, '--json'],
      { env: { ...process.env, HOME: f.profile, USERPROFILE: f.profile, CAVEAT_HOME: join(f.profile, 'knowledge'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', GROK_HOME: '', CURSOR_HOME: '' }, encoding: 'utf8', timeout: 60000 });
    expect(cli.status, cli.stderr + cli.stdout).toBe(0);
    const events = cli.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(events[0]).toMatchObject({ phase: 'input', event: 'issued', sequence: 1 });
    expect(events.at(-1)).toMatchObject({ status: 'ready', filesystemWrites: 0, existingProcessOperations: 0 });
    expect(events.map(row => row.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(cli.stdout).not.toContain(f.root); expect(readdirSync(f.paths.root)).toEqual(before); expect(existsSync(f.paths.lock)).toBe(false);
    expect(readFileSync(options.npmCli)).toEqual(npmBefore); expect(readFileSync(settings, 'utf8')).toBe('{"mcpServers":{}}\n');
  });
});
describe('separately journaled persisted recovery execution', () => {
  for (const mode of ['backup', 'working', 'installed', 'partial', 'failed-known'] as const) it('restores a known ' + mode + ' checkpoint without writing old evidence', { timeout: 120000 }, async () => {
    const r = await recoveryFixture(mode), events: { sequence: number; event: string }[] = [];
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => events.push(event), async () => tables());
    expect(result).toMatchObject({ status: 'restored', existingProcessOperations: 0, privilegeElevation: false });
    expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original); expect(readFileSync(join(r.f.binDirectory, 'caveat'))).toEqual(r.oldLeaf);
    expect(existsSync(join(r.f.paths.root, 'shell'))).toBe(false); expect(existsSync(r.f.paths.lock)).toBe(false); r.unchanged();
    const attempt = join(r.f.paths.root, result.runId!), journal = parseGlobalMutationJournal(readFileSync(join(attempt, 'journal.jsonl')), r.session.planSha256);
    const finalRecord = journal.records.filter(row => row.kind === 'result').at(-1)!;
    expect(JSON.parse(readFileSync(join(attempt, 'state-' + journal.header.runId + '-' + finalRecord.sequence + '.json'), 'utf8'))).toMatchObject({ renameAttempted: true, renameIssued: true, state: { confirmed: true } });
    expect(journal.status).toBe('complete'); expect(await inspectGlobalRecoveryAttempt(attempt, r.session.planSha256)).toMatchObject({ status: 'observed', journalStatus: 'complete', currentObjects: 'not-assessed', executionPermission: false, filesystemWrites: 0 }); expect(events.map(row => row.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(events.at(-1)?.event).toBe('restored');
  });
  it('stops a readable npm writer before creating a new run or changing the original', { timeout: 120000 }, async () => {
    const r = await recoveryFixture(), before = readdirSync(r.f.paths.root);
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables(true));
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0, runId: null }); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
    expect(existsSync(r.f.packageRoot)).toBe(false);
  });
  it('requires the reviewed full evidence digest before creating a run', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'), before = readdirSync(r.f.paths.root);
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, '0'.repeat(64), () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
  });
  it('leaves an interrupted new intent pending and never starts the same recovery again', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup');
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => { if (event.event === 'intent-persisted') throw Error('fixture transport lost'); }, async () => tables());
    expect(result).toMatchObject({ status: 'unknown' }); r.unchanged(); expect(existsSync(r.f.packageRoot)).toBe(false);
    const journal = readFileSync(join(r.f.paths.root, result.runId!, 'journal.jsonl')); expect(parseGlobalMutationJournal(journal, r.session.planSha256).status).toBe('pending');
    const before = readdirSync(r.f.paths.root), second = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
    expect(second).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before);
    expect(readFileSync(join(r.f.paths.root, result.runId!, 'journal.jsonl'))).toEqual(journal); r.unchanged();
  });
});
describe('recovery fresh boundaries and immutable source evidence', () => {
  it('keeps owned deployment paths strict when a settings input aliases them', { timeout: 60000 }, async () => {
    const f = fixture(), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    try {
      const plan = structuredClone(admission.plan);
      plan.schema = 'caveat.global_migration_plan.v1';
      plan.aliases.push({ path: f.config, canonical: f.paths.pointer });
      plan.baseline.protectedFiles.push({ file: f.config, rows: snapshotGlobalTree(f.config) });
      const observed = globalRecoveryConfigPaths(plan);
      expect(observed).not.toContain(f.config); expect(observed).not.toContain(f.paths.pointer);
    } finally { admission.close(); }
  });
  for (const changed of ['original', 'working', 'generated', 'owned-pointer', 'absent-management'] as const) it('refuses changed ' + changed + ' before private run creation', { timeout: 120000 }, async () => {
    const r = await recoveryFixture(changed === 'working' ? 'working' : 'installed');
    if (changed === 'original') appendFileSync(join(r.session.runDirectory, 'original-package/package.json'), ' ');
    if (changed === 'working') appendFileSync(join(r.f.packageRoot, 'package.json'), ' ');
    if (changed === 'generated') appendFileSync(join(r.f.binDirectory, 'caveat'), 'changed');
    if (changed === 'owned-pointer') appendFileSync(r.f.paths.pointer, ' ');
    if (changed === 'absent-management') writeFileSync(join(r.f.globalRoot, '.package-lock.json'), '{}');
    const before = readdirSync(r.f.paths.root), result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0, runId: null }); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
  });
  it.skipIf(isWindows())('refuses changed parent protection without repairing it', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'); chmodSync(r.f.paths.root, 0o755);
    const before = readdirSync(r.f.paths.root), result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before); expect(statSync(r.f.paths.root).mode & 0o777).toBe(0o755); r.unchanged();
  });
  for (const kind of ['pending', 'torn', 'unknown'] as const) it('never executes a source ' + kind + ' intent', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'), file = join(r.session.runDirectory, 'journal.jsonl'), current = parseGlobalMutationJournal(readFileSync(file), r.session.planSha256);
    const intent = JSON.stringify({ sequence: current.nextSequence, previousSha256: current.lastSha256, kind: 'intent', step: 'interrupted', operation: 'restore', stateSha256: 'a'.repeat(64) }) + '\n';
    appendFileSync(file, intent);
    if (kind === 'torn') appendFileSync(file, '{torn');
    if (kind === 'unknown') appendFileSync(file, JSON.stringify({ sequence: current.nextSequence + 1, previousSha256: sha(Buffer.from(intent)), kind: 'result', step: 'interrupted', operation: 'restore', stateSha256: null, outcome: 'unknown' }) + '\n');
    const before = readFileSync(file), dirs = readdirSync(r.f.paths.root), result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readFileSync(file)).toEqual(before); expect(readdirSync(r.f.paths.root)).toEqual(dirs);
  });
  it('leaves a foreign installer lock unchanged before creating a run', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'), bytes = Buffer.from('foreign lock'); writeFileSync(r.f.paths.lock, bytes, { mode: 0o600 });
    const before = readdirSync(r.f.paths.root), result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readFileSync(r.f.paths.lock)).toEqual(bytes); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
  });
  it('rechecks the native process boundary after intent flush and before issuing a rename', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'); let blocked = false;
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => { if (event.event === 'intent-persisted') blocked = true; }, async () => tables(blocked));
    expect(result).toMatchObject({ status: 'unknown' }); expect(existsSync(r.f.packageRoot)).toBe(false); r.unchanged();
    const attempt = join(r.f.paths.root, result.runId!), journal = parseGlobalMutationJournal(readFileSync(join(attempt, 'journal.jsonl')), r.session.planSha256);
    expect(journal.status).toBe('unknown'); const last = journal.records.at(-1)!;
    const record = JSON.parse(readFileSync(join(attempt, 'state-' + journal.header.runId + '-' + last.sequence + '.json'), 'utf8'));
    expect(record).toMatchObject({ renameAttempted: false, renameIssued: false, state: { confirmed: false } });
    expect(await inspectGlobalRecoveryAttempt(attempt, r.session.planSha256)).toMatchObject({ status: 'stopped', journalStatus: 'unknown', executionPermission: false });
  });
  it('persists a known partial restoration when a new process blocks the next step', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup'); let blocked = false;
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => { if (event.phase === 'restore-package' && event.event === 'completed') blocked = true; }, async () => tables(blocked));
    expect(result).toMatchObject({ status: 'unknown' }); expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original); expect(existsSync(join(r.f.binDirectory, 'caveat'))).toBe(false); r.unchanged();
    const attempt = join(r.f.paths.root, result.runId!), journal = parseGlobalMutationJournal(readFileSync(join(attempt, 'journal.jsonl')), r.session.planSha256);
    expect(journal.status).toBe('ready'); expect(await inspectGlobalRecoveryAttempt(attempt, r.session.planSha256)).toMatchObject({ journalStatus: 'ready', currentObjects: 'not-assessed', executionPermission: false });
  });
  it('independently refuses a changed restored object after its writer guard closes', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup');
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => { if (event.phase === 'readback' && event.event === 'issued') appendFileSync(join(r.f.packageRoot, 'package.json'), 'changed'); }, async () => tables());
    expect(result).toMatchObject({ status: 'unknown', phase: 'readback' }); expect(readFileSync(join(r.f.packageRoot, 'package.json'), 'utf8')).toContain('changed'); r.unchanged();
  });
  it('restores npm management after the package and before the old leaf', { timeout: 120000 }, async () => {
    const r = await recoveryFixture('backup', f => writeFileSync(join(f.globalRoot, '.package-lock.json'), '{"lockfileVersion":3}\n', { mode: 0o600 })), phases: string[] = [];
    const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => { if (event.event === 'completed') phases.push(event.phase); }, async () => tables());
    expect(result).toMatchObject({ status: 'restored' }); expect(phases.indexOf('restore-package')).toBeLessThan(phases.indexOf('restore-npm-management')); expect(phases.indexOf('restore-npm-management')).toBeLessThan(phases.indexOf('restore-leaf')); r.unchanged();
    expect(readFileSync(join(r.f.globalRoot, '.package-lock.json'), 'utf8')).toBe('{"lockfileVersion":3}\n');
  });
});
it('uses the built recovery CLI with the real collector and read-only attempt inspector', { timeout: 120000 }, async () => {
  const r = await recoveryFixture('backup'), cli = fileURLToPath(new URL('../../../apps/cli/dist/caveat.js', import.meta.url));
  const env = { ...process.env, HOME: r.f.profile, USERPROFILE: r.f.profile, CAVEAT_HOME: join(r.f.profile, 'knowledge'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', GROK_HOME: '', CURSOR_HOME: '' };
  const completed = spawnSync(process.execPath, [cli, 'deployment', 'global-recover', basename(r.session.runDirectory), '--plan-sha256', r.session.planSha256, '--evidence-sha256', r.evidenceSha256, '--json'], { env, encoding: 'utf8', timeout: 60000 });
  expect(completed.status, completed.stderr + completed.stdout).toBe(0); const events = completed.stdout.trim().split('\n').map(line => JSON.parse(line));
  expect(events[0]).toMatchObject({ phase: 'input', event: 'issued', sequence: 1 }); const restored = events.at(-1); expect(restored).toMatchObject({ status: 'restored' });
  expect(events.map(row => row.sequence)).toEqual(events.map((_, index) => index + 1)); expect(completed.stdout).not.toContain(r.f.root); r.unchanged();
  const inspected = spawnSync(process.execPath, [cli, 'deployment', 'global-inspect-recovery', restored.runId!, '--plan-sha256', r.session.planSha256, '--json'], { env, encoding: 'utf8', timeout: 60000 });
  expect(inspected.status, inspected.stderr).toBe(0); expect(JSON.parse(inspected.stdout)).toMatchObject({ status: 'observed', journalStatus: 'complete', currentObjects: 'not-assessed', filesystemWrites: 0, childProcesses: 0, executionPermission: false }); r.unchanged();
});
it('keeps changed or torn recovery-attempt evidence read-only and without an execution permit', { timeout: 120000 }, async () => {
  const r = await recoveryFixture('backup'), result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
  expect(result.status).toBe('restored'); const directory = join(r.f.paths.root, result.runId!), file = join(directory, 'journal.jsonl'), bytes = readFileSync(file);
  appendFileSync(file, '{torn'); const torn = readFileSync(file);
  expect(await inspectGlobalRecoveryAttempt(directory, r.session.planSha256)).toMatchObject({ status: 'stopped', journalStatus: 'torn', executionPermission: false, currentObjects: 'not-assessed' });
  expect(readFileSync(file)).toEqual(torn); writeFileSync(file, bytes);
  const journal = parseGlobalMutationJournal(bytes, r.session.planSha256), row = journal.records.find(value => value.kind === 'result')!;
  const state = join(directory, 'state-' + journal.header.runId + '-' + row.sequence + '.json'); appendFileSync(state, ' '); const changed = readFileSync(state);
  await expect(inspectGlobalRecoveryAttempt(directory, r.session.planSha256)).rejects.toThrow('state_changed'); expect(readFileSync(state)).toEqual(changed); r.unchanged();
});
it('refuses a recovery-directory alias substituted after close', { timeout: 120000 }, async () => {
  const r = await recoveryFixture('installed');
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.phase !== 'readback' || event.event !== 'issued') return;
    const directory = join(r.f.paths.root, event.runId!), relocated = directory + '.relocated'; renameSync(directory, relocated); symlinkSync(relocated, directory, isWindows() ? 'junction' : 'dir');
  }, async () => tables());
  expect(result).toMatchObject({ status: 'unknown', phase: 'readback' }); r.unchanged(); expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original);
});
describe('fresh recovery from confirmed partial attempts', () => {
  for (const [mode, stop] of [['backup', 'restore-package'], ['working', 'quarantine-working'], ['installed', 'quarantine-generated'], ['partial', 'quarantine-generated'], ['failed-known', 'quarantine-working']] as const)
    it('rebinds a ' + mode + ' partial attempt and restores through a separate journal', { timeout: 180000 }, async () => {
      const r = await partialRecovery(mode, stop);
      if (mode === 'backup' || mode === 'working') { const file = join(r.attempt, 'source.json'), header = JSON.parse(readFileSync(file, 'utf8'));
        if (mode === 'backup') {
          header.schema = 'caveat.global_recovery_source.v1'; header.evidenceSha256 = header.admission.sourceEvidenceSha256; delete header.admission;
        } else {
          header.admission.schema = 'caveat.global_recovery_admission.v2'; delete header.admission.protection.configPaths;
          header.admission.protection.objects = r.session.plan.protectedObjects;
          header.evidenceSha256 = sha(Buffer.from(JSON.stringify(header.admission)));
        }
        const digest = header.evidenceSha256, legacy = join(r.f.paths.root, 'global-recovery-' + digest.slice(0, 32)); writeFileSync(file, JSON.stringify(header) + '\n');
        const journalFile = join(r.attempt, 'journal.jsonl'), journal = parseGlobalMutationJournal(readFileSync(journalFile), r.session.planSha256);
        const stateHashes = new Map<number, string>();
        for (const event of journal.records) if (event.kind === 'result' && event.stateSha256) {
          const stateFile = join(r.attempt, 'state-' + journal.header.runId + '-' + event.sequence + '.json');
          const state = JSON.parse(readFileSync(stateFile, 'utf8').replaceAll(JSON.stringify(r.attempt), JSON.stringify(legacy))); state.sourceEvidenceSha256 = digest; state.state.sourceEvidenceSha256 = digest;
          const bytes = Buffer.from(JSON.stringify(state) + '\n'); writeFileSync(stateFile, bytes); stateHashes.set(event.sequence, sha(bytes));
        }
        let model = await withGlobalMigrationEvidence(r.session.runDirectory, r.session.planSha256, async source => recoveryModelFromMigration(source, r.session.runDirectory));
        model.sourceEvidenceSha256 = digest;
        let previous = JSON.stringify(journal.header) + '\n', encoded = previous;
        for (const event of journal.records) {
          const value = { ...event, previousSha256: sha(Buffer.from(previous)),
            ...(event.kind === 'intent' || event.kind === 'complete' ? { stateSha256: sha(Buffer.from(JSON.stringify(model))) } : {}),
            ...(stateHashes.has(event.sequence) ? { stateSha256: stateHashes.get(event.sequence) } : {}) };
          previous = JSON.stringify(value) + '\n'; encoded += previous;
          if (event.kind === 'result' && event.stateSha256) model = JSON.parse(readFileSync(join(r.attempt, 'state-' + journal.header.runId + '-' + event.sequence + '.json'), 'utf8')).state;
        }
        writeFileSync(journalFile, encoded);
        renameSync(r.attempt, legacy); r.attempt = legacy; }
      const unchanged = savedRecoveryFiles(r.attempt), plan = await freshRecoveryPlan(r);
      expect((await freshRecoveryPlan(r)).evidenceSha256).toBe(plan.evidenceSha256);
      const result = await recoverGlobalMigration(r.attempt, r.session.planSha256, plan.evidenceSha256, () => {}, async () => tables());
      expect(result).toMatchObject({ status: 'restored', existingProcessOperations: 0, privilegeElevation: false }); expect(result.runId).not.toBe(basename(r.attempt));
      expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original); expect(readFileSync(join(r.f.binDirectory, 'caveat'))).toEqual(r.oldLeaf);
      expect(existsSync(join(r.f.paths.root, 'shell'))).toBe(false); unchanged(); r.unchanged();
      const second = join(r.f.paths.root, result.runId!);
      expect(await inspectGlobalRecoveryAttempt(second, r.session.planSha256)).toMatchObject({ currentObjects: 'not-assessed', executionPermission: false, journalStatus: 'complete' });
      const current = await planGlobalRecoveryWithCollector(second, r.session.planSha256, async () => tables()); expect(current.status).toBe('ready');
      const dirs = readdirSync(r.f.paths.root), repeated = await recoverGlobalMigration(r.attempt, r.session.planSha256, plan.evidenceSha256, () => {}, async () => tables());
      expect(repeated).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(dirs); unchanged(); r.unchanged();
    });
  for (const changed of ['current', 'source', 'owned-pointer', 'absent', 'writer', 'alias-parent'] as const) it('rejects a fresh plan after changed ' + changed, { timeout: 180000 }, async () => {
    const r = await partialRecovery(), unchanged = savedRecoveryFiles(r.attempt), plan = await freshRecoveryPlan(r);
    if (changed === 'current') appendFileSync(join(r.f.packageRoot, 'package.json'), 'changed');
    if (changed === 'source') appendFileSync(join(r.attempt, 'source.json'), ' ');
    if (changed === 'owned-pointer') appendFileSync(r.f.paths.pointer, ' ');
    if (changed === 'absent') writeFileSync(join(r.f.binDirectory, 'caveat'), 'foreign object', { mode: 0o600 });
    if (changed === 'alias-parent') { const moved = r.attempt + '.moved'; renameSync(r.attempt, moved); symlinkSync(moved, r.attempt, isWindows() ? 'junction' : 'dir'); }
    const before = readdirSync(r.f.paths.root), result = await recoverGlobalMigration(r.attempt, r.session.planSha256, plan.evidenceSha256, () => {}, async () => tables(changed === 'writer'));
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
    if (changed !== 'source') unchanged();
    expect((await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables(changed === 'writer'))).status).toBe(changed === 'owned-pointer' ? 'ready' : 'stopped');
  });
  for (const kind of ['pending', 'torn', 'unknown'] as const) it('never resumes an attempt with a ' + kind + ' intent', { timeout: 180000 }, async () => {
    const r = await partialRecovery(), file = join(r.attempt, 'journal.jsonl'), j = r.journal;
    const intent = JSON.stringify({ sequence: j.nextSequence, previousSha256: j.lastSha256, kind: 'intent', step: 'interrupted', operation: 'restore', stateSha256: 'a'.repeat(64) }) + '\n';
    appendFileSync(file, intent); if (kind === 'torn') appendFileSync(file, '{torn');
    if (kind === 'unknown') appendFileSync(file, JSON.stringify({ sequence: j.nextSequence + 1, previousSha256: sha(Buffer.from(intent)), kind: 'result', step: 'interrupted', operation: 'restore', stateSha256: null, outcome: 'unknown' }) + '\n');
    const before = readdirSync(r.f.paths.root), unchanged = savedRecoveryFiles(r.attempt);
    expect((await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables())).status).toBe('stopped');
    const result = await recoverGlobalMigration(r.attempt, r.session.planSha256, 'a'.repeat(64), () => {}, async () => tables());
    expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before); unchanged(); r.unchanged();
  });
  it('rejects a source cycle without creating an attempt or rewriting the chain', { timeout: 180000 }, async () => {
    const r = await partialRecovery(), file = join(r.attempt, 'source.json'), source = JSON.parse(readFileSync(file, 'utf8')); source.sourceRun = basename(r.attempt);
    writeFileSync(file, JSON.stringify(source) + '\n'); const before = readdirSync(r.f.paths.root), unchanged = savedRecoveryFiles(r.attempt);
    expect((await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables())).status).toBe('stopped');
    expect(readdirSync(r.f.paths.root)).toEqual(before); unchanged(); r.unchanged();
  });
});
it('continues through two confirmed partial journals without reusing either attempt', { timeout: 240000 }, async () => {
  const r = await partialRecovery('installed', 'quarantine-generated'), firstUnchanged = savedRecoveryFiles(r.attempt), first = await freshRecoveryPlan(r); let blocked = false;
  const second = await recoverGlobalMigration(r.attempt, r.session.planSha256, first.evidenceSha256, event => { if (event.phase === 'quarantine-generated' && event.event === 'completed') blocked = true; }, async () => tables(blocked));
  expect(second.status).toBe('unknown'); const attempt = join(r.f.paths.root, second.runId!), secondUnchanged = savedRecoveryFiles(attempt);
  const plan = await freshRecoveryPlan({ ...r, attempt });
  const last = await recoverGlobalMigration(attempt, r.session.planSha256, plan.evidenceSha256, () => {}, async () => tables());
  expect(last.status).toBe('restored'); expect(new Set([basename(r.attempt), second.runId, last.runId]).size).toBe(3);
  expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original); firstUnchanged(); secondUnchanged(); r.unchanged();
  const finalSource = join(r.f.paths.root, last.runId!, 'source.json'), source = JSON.parse(readFileSync(finalSource, 'utf8'));
  source.admission.sourceDataSha256 = 'f'.repeat(64); writeFileSync(finalSource, JSON.stringify(source) + '\n');
  const before = readdirSync(r.f.paths.root); expect((await planGlobalRecoveryWithCollector(join(r.f.paths.root, last.runId!), r.session.planSha256, async () => tables())).status).toBe('stopped');
  expect(readdirSync(r.f.paths.root)).toEqual(before); firstUnchanged(); secondUnchanged(); r.unchanged();
});
it('derives scope from the original seed even when forged result files and journal hashes agree', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), sourcePath = join(r.attempt, 'source.json'), sourceBytes = readFileSync(sourcePath), journalPath = join(r.attempt, 'journal.jsonl');
  const journalBytes = readFileSync(journalPath), row = r.journal.records.find(value => value.kind === 'result')!;
  const file = join(r.attempt, 'state-' + r.journal.header.runId + '-' + row.sequence + '.json'), bytes = readFileSync(file), dirs = readdirSync(r.f.paths.root);
  for (const changed of ['path', 'order', 'inode', 'content', 'rename', 'source-digest', 'source-journal', 'admission'] as const) {
    const record = JSON.parse(bytes.toString()), source = JSON.parse(sourceBytes.toString());
    if (changed === 'path') record.state.objects[0].original.directory = r.f.profile;
    if (changed === 'order') record.step = 'restore.caveat';
    if (changed === 'inode') record.result.treeAfter[0].identity.ino = '123456';
    if (changed === 'content') record.result.treeAfter.find((value: { identity: { kind: string } }) => value.identity.kind === 'file').identity.contentSha256 = 'b'.repeat(64);
    if (changed === 'rename') record.renameIssued = false;
    if (changed === 'source-digest') source.evidenceSha256 = 'b'.repeat(64);
    if (changed === 'source-journal') source.journalSha256 = 'b'.repeat(64);
    if (changed === 'admission') source.admission = { directories: [r.f.profile] };
    writeFileSync(sourcePath, JSON.stringify(source) + '\n'); const data = Buffer.from(JSON.stringify(record) + '\n'); writeFileSync(file, data);
    const lines = journalBytes.toString().trim().split('\n').map(line => JSON.parse(line)); let encoded = JSON.stringify(lines[0]) + '\n';
    for (const event of lines.slice(1)) { event.previousSha256 = sha(Buffer.from(encoded.slice(encoded.lastIndexOf('\n', encoded.length - 2) + 1))); if (event.sequence === row.sequence) event.stateSha256 = sha(data); encoded += JSON.stringify(event) + '\n'; }
    writeFileSync(journalPath, encoded); const unchanged = savedRecoveryFiles(r.attempt);
    expect((await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables())).status, changed).toBe('stopped');
    const result = await recoverGlobalMigration(r.attempt, r.session.planSha256, 'a'.repeat(64), () => {}, async () => tables());
    expect(result, changed).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(dirs); unchanged(); r.unchanged();
  }
});
it('bounds source-chain depth before current-object admission', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), header = readFileSync(join(r.attempt, 'journal.jsonl'), 'utf8').split('\n')[0] + '\n'; let parent = basename(r.session.runDirectory);
  for (let i = 0; i < 9; i++) {
    const evidenceSha256 = createHash('sha256').update('bounded synthetic history ' + i).digest('hex'), name = 'global-recovery-' + evidenceSha256.slice(0, 32), directory = join(r.f.paths.root, name);
    mkdirSync(directory, { mode: 0o700 }); writeFileSync(join(directory, 'source.json'), JSON.stringify({ schema: 'caveat.global_recovery_source.v2', admission: null,
      sourceRun: parent, planSha256: r.session.planSha256, evidenceSha256, journalSha256: 'a'.repeat(64) }) + '\n', { mode: 0o600 });
    writeFileSync(join(directory, 'journal.jsonl'), header, { mode: 0o600 }); if (isWindows()) runWindowsAclPrivateTree(directory); parent = name;
  }
  const before = readdirSync(r.f.paths.root), result = await planGlobalRecoveryWithCollector(join(r.f.paths.root, parent), r.session.planSha256, async () => tables());
  expect(result.status).toBe('stopped'); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
});
it('keeps chain source files unchanged across a new pending intent and refuses to plan from it', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), unchanged = savedRecoveryFiles(r.attempt), plan = await freshRecoveryPlan(r);
  const result = await recoverGlobalMigration(r.attempt, r.session.planSha256, plan.evidenceSha256, event => { if (event.event === 'intent-persisted') throw Error('fixture lost observer'); }, async () => tables());
  expect(result.status).toBe('unknown'); const next = join(r.f.paths.root, result.runId!);
  expect(await inspectGlobalRecoveryAttempt(next, r.session.planSha256)).toMatchObject({ journalStatus: 'pending', currentObjects: 'not-assessed', executionPermission: false });
  expect((await planGlobalRecoveryWithCollector(next, r.session.planSha256, async () => tables())).status).toBe('stopped'); unchanged(); r.unchanged();
});
it('independently reopens every source directory after chain recovery closes', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), unchanged = savedRecoveryFiles(r.attempt), plan = await freshRecoveryPlan(r);
  const result = await recoverGlobalMigration(r.attempt, r.session.planSha256, plan.evidenceSha256, event => {
    if (event.phase === 'readback' && event.event === 'issued') { const moved = r.attempt + '.moved'; renameSync(r.attempt, moved); symlinkSync(moved, r.attempt, isWindows() ? 'junction' : 'dir'); }
  }, async () => tables());
  expect(result).toMatchObject({ status: 'unknown', phase: 'readback' }); unchanged(); r.unchanged(); expect(statSync(join(r.f.packageRoot, 'package.json')).ino).toBe(r.original);
});
it('uses the built read-only recovery plan CLI with its real native collector', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), unchanged = savedRecoveryFiles(r.attempt), cli = fileURLToPath(new URL('../../../apps/cli/dist/caveat.js', import.meta.url));
  const env = { ...process.env, HOME: r.f.profile, USERPROFILE: r.f.profile, CAVEAT_HOME: join(r.f.profile, 'knowledge'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', GROK_HOME: '', CURSOR_HOME: '' };
  const before = readdirSync(r.f.paths.root), result = spawnSync(process.execPath, [cli, 'deployment', 'global-recovery-plan', basename(r.attempt), '--plan-sha256', r.session.planSha256, '--json'], { env, encoding: 'utf8', timeout: 60000 });
  expect(result.status, result.stderr).toBe(0); const events = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  expect(events[0]).toMatchObject({ phase: 'input', event: 'issued', sequence: 1 }); expect(events.map(row => row.sequence)).toEqual(events.map((_, i) => i + 1));
  expect(events.at(-1)).toMatchObject({ schema: 'caveat.global_recovery_plan.v1', status: 'ready', executionPermission: false, filesystemWrites: 0 });
  expect(result.stdout).not.toContain(r.f.root); expect(readdirSync(r.f.paths.root)).toEqual(before); unchanged(); r.unchanged();
});

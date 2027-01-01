import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, chmodSync, appendFileSync, symlinkSync, renameSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { recoverGlobalMigration } from '../src/managedGlobalRecoveryExecution.js';
import { planGlobalRecoveryWithCollector } from '../src/managedGlobalRecoveryChain.js';
import { coordinateGlobalMigration } from '../src/managedGlobalCoordinator.js';
import { managedShellStatusCurrent } from '../src/managedGlobalShellStatus.js';
import { bindGlobalAdmission, bindGlobalMigration } from '../src/managedGlobalMigration.js';
import { isWindows } from '../src/platform.js';
import { assertGlobalRecoveryBinding, inspectGlobalMigrationRecovery } from '../src/managedGlobalRecovery.js';
import { bindGlobalPathGuard } from '../src/managedGlobalGuard.js';
import { createPosixGlobalGuard } from '../src/managedPosixGuard.js';
import { globalFilesystemNativeSpec } from '../src/platform.js';
import { prepareGlobalShellInstallation } from '../src/managedGlobalShell.js';
import { sha, tables, fixture, removeFixtureWorking, fixtureCoordinatorAdmission, assertRecoveryEvidence } from './fixtures/managedGlobalMigration.js';

describe('native shell publication confirmation diagnostics', () => {
  it('confirms published manifest identities and a fresh recovery plan', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      await removeFixtureWorking(session);
      const result = await session.shell.install();
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'installed' });
    } finally { session.close(); }
    const recovery = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables());
    expect(recovery, JSON.stringify(recovery)).toMatchObject({ status: 'ready', currentObjects: 'confirmed' });
  });
  for (const attribute of ['ctime', 'securitySha256', 'contentSha256'] as const) it('identifies a binding and differing ' + attribute + ' without permitting recovery', () => {
    const row = { relativePath: 'manifest.json', identity: { dev: '1', ino: '2', kind: 'file' as const, size: '3', links: '1', mtime: '4', ctime: '5', owner: '6', group: '7', mode: 0o600, securitySha256: 'a'.repeat(64), contentSha256: 'b'.repeat(64) } };
    const current = structuredClone(row); current.identity[attribute] = 'changed';
    try { assertGlobalRecoveryBinding(() => [current], [row], '/fixture/shell', 'manifest.json'); }
    catch (error) {
      expect(error).toMatchObject({ message: 'global_recovery_binding_changed', diagnostic: { directory: '/fixture/shell', name: 'manifest.json', records: [{ relativePath: 'manifest.json', attributes: [attribute] }] } });
      return;
    }
    throw Error('expected refusal');
  });
});
describe('persisted global migration recovery inspection', () => {
  it('freshly assesses a shell verify unknown journal before proposing recovery', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      await removeFixtureWorking(session);
      const shell = prepareGlobalShellInstallation(session.guard, session.journal, session.engine, session.runDirectory,
        f.paths.root, session.plan.shellPlan, async () => {
          if (existsSync(join(f.paths.root, 'shell'))) throw Object.assign(Error('fixture_post_publish_verify_failed'),
            { diagnostic: { path: join(f.paths.root, 'shell') } });
          await session.engine.verifyCurrent();
        }, session.plan.baseline.node);
      expect((await shell.install()).status).toBe('unknown');
      expect(session.journal.read().records.at(-1)).toMatchObject({ step: 'verify.publish.generated.shell', outcome: 'unknown' });
    } finally { session.close(); }
    const before = readFileSync(join(session.runDirectory, 'journal.jsonl')), files = readdirSync(session.runDirectory);
    const result = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables());
    expect(result).toMatchObject({ filesystemWrites: 0, existingProcessOperations: 0, executionPermission: false,
      diagnostic: { journal: { status: 'unknown', lastEvent: { step: 'verify.publish.generated.shell', outcome: 'unknown',
        reason: 'fixture_post_publish_verify_failed', diagnostic: { path: join(f.paths.root, 'shell') } } } },
      proposal: { kind: 'rollback-known', automaticExecution: false } });
    expect(result).toHaveProperty('observations', expect.arrayContaining([
      expect.objectContaining({ step: 'original.package', state: 'known' }),
      expect.objectContaining({ step: 'generated.shell', state: 'known' }),
    ]));
    expect(result).toMatchObject({ status: 'ready', currentObjects: 'confirmed', processAssessment: { consumers: 0, writers: 0 } });
    expect(readFileSync(join(session.runDirectory, 'journal.jsonl'))).toEqual(before);
    expect(readdirSync(session.runDirectory)).toEqual(files); expect(existsSync(f.paths.lock)).toBe(false);
    expect(await recoverGlobalMigration(session.runDirectory, session.planSha256, '0'.repeat(64), () => {}, async () => tables()))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, runId: null });
    expect(await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables(true)))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, processAssessment: { writers: 1 } });
    writeFileSync(f.paths.lock, 'foreign installer');
    expect(await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables()))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, reason: expect.stringContaining('installer_busy') });
    rmSync(f.paths.lock);
    expect(readFileSync(join(session.runDirectory, 'journal.jsonl'))).toEqual(before);
    const lines = before.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    let previous = JSON.stringify(lines[0]) + '\n', forged = previous;
    for (const [index, row] of lines.slice(1).entries()) {
      if (index === lines.length - 3) row.stateSha256 = '0'.repeat(64);
      row.previousSha256 = sha(Buffer.from(previous)); previous = JSON.stringify(row) + '\n'; forged += previous;
    }
    writeFileSync(join(session.runDirectory, 'journal.jsonl'), forged);
    expect(await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables()))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, reason: expect.stringContaining('verify_intent_unbound') });
    writeFileSync(join(session.runDirectory, 'journal.jsonl'), before);
    expect(await recoverGlobalMigration(session.runDirectory, session.planSha256, result.evidenceSha256!, () => {}, async () => tables()))
      .toMatchObject({ status: 'restored', phase: 'readback', existingProcessOperations: 0 });
  });
  it('opens installed shell/original evidence read-only with no execution permission', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { await removeFixtureWorking(session); expect((await session.shell.install()).status).toBe('installed'); } finally { session.close(); }
    const before = readdirSync(session.runDirectory), journal = readFileSync(join(session.runDirectory, 'journal.jsonl'));
    const result = await inspectGlobalMigrationRecovery(session.runDirectory, session.planSha256);
    expect(result).toMatchObject({ status: 'observed', reason: 'recorded_state_matches', filesystemWrites: 0, childProcesses: 0, executionPermission: false, automaticRecovery: false });
    expect(result.observations.every(row => ['known', 'absent'].includes(row.state))).toBe(true);
    expect(readdirSync(session.runDirectory)).toEqual(before); expect(readFileSync(join(session.runDirectory, 'journal.jsonl'))).toEqual(journal);
  });
  it.each(['pending', 'unknown', 'torn'] as const)('stops on a %s journal without replay or writes', { timeout: 60000 }, async kind => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try {
      expect((await session.engine.preserveAll()).status).toBe('preserved');
      if (kind !== 'torn') session.journal.intent('interruption', 'wrapper', 'a'.repeat(64));
      if (kind === 'unknown') session.journal.result('interruption', 'wrapper', 'unknown', null);
    } finally { session.close(); }
    if (kind === 'torn') appendFileSync(join(session.runDirectory, 'journal.jsonl'), '{incomplete');
    const before = readFileSync(join(session.runDirectory, 'journal.jsonl'));
    const inspected = await inspectGlobalMigrationRecovery(session.runDirectory, session.planSha256);
    expect(inspected).toMatchObject({ status: 'stopped', reason: 'interrupted_or_unknown', journalStatus: kind, filesystemWrites: 0,
      observations: expect.arrayContaining([expect.objectContaining({ step: 'original.package', state: 'known' })]) });
    const plan = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables());
    expect(plan).toMatchObject({ status: 'stopped', executionPermission: false, filesystemWrites: 0,
      diagnostic: { journal: { status: kind } }, proposal: { kind: 'rollback-known', automaticExecution: false } });
    assertRecoveryEvidence(inspected);
    expect(await recoverGlobalMigration(session.runDirectory, session.planSha256, inspected.evidenceSha256, () => {}, async () => tables()))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, runId: null });
    expect(readFileSync(join(session.runDirectory, 'journal.jsonl'))).toEqual(before); expect(existsSync(f.packageRoot)).toBe(false);
  });
  it('keeps an initial pending intent without state evidence unconfirmed', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { session.journal.intent('preserve.package', 'retain', 'a'.repeat(64)); } finally { session.close(); }
    expect(await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables()))
      .toMatchObject({ status: 'stopped', filesystemWrites: 0, executionPermission: false,
        diagnostic: { inspectionReason: 'interrupted_or_unknown', journal: { status: 'pending', lastEvent: { step: 'preserve.package' } } },
        proposal: { objects: [], automaticExecution: false } });
    expect(existsSync(f.packageRoot)).toBe(true);
  });
  it('refuses a changed state file and wrong plan hash without changing originals', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables()); let name: string;
    try { await session.engine.preserveAll(); const current = session.journal.read(); name = 'state-' + current.header.runId + '-' + current.records.at(-1)!.sequence + '.json'; } finally { session.close(); }
    await expect(inspectGlobalMigrationRecovery(session.runDirectory, '0'.repeat(64))).rejects.toThrow('plan_hash_changed');
    const file = join(session.runDirectory, name!), bytes = readFileSync(file); writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]));
    await expect(inspectGlobalMigrationRecovery(session.runDirectory, session.planSha256)).rejects.toThrow('state_hash_changed');
    expect(existsSync(join(session.runDirectory, 'original-package/package.json'))).toBe(true); expect(existsSync(f.packageRoot)).toBe(false);
  });
  it('keeps a changed original and reports its current state unknown rather than restoring or reconstructing it', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { await session.engine.preserveAll(); } finally { session.close(); }
    const file = join(session.runDirectory, 'original-package/dist/caveat.js'); writeFileSync(file, 'changed original');
    const result = await inspectGlobalMigrationRecovery(session.runDirectory, session.planSha256);
    expect(result.status).toBe('stopped'); expect(result.observations).toContainEqual(expect.objectContaining({ step: 'original.package', state: 'unknown', diagnostic: expect.objectContaining({ directory: session.runDirectory, name: 'original-package' }) }));
    const recovery = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables());
    expect(recovery).toMatchObject({ status: 'stopped', reason: 'global_recovery_current_state_unconfirmed', diagnostic: { observations: expect.arrayContaining([expect.objectContaining({ step: 'original.package', diagnostic: expect.objectContaining({ name: 'original-package', records: expect.arrayContaining([expect.objectContaining({ attributes: expect.arrayContaining(['contentSha256']) })]) }) })]) } });
    expect(readFileSync(file, 'utf8')).toBe('changed original'); expect(existsSync(f.packageRoot)).toBe(false);
  });
});
it('binds an accepted bin alias and stops if it changes before preservation', { timeout: 60000 }, async () => {
  const f = fixture(), alias = join(f.root, 'bin-alias'), other = join(f.root, 'other-bin'); mkdirSync(other, { mode: 0o700 });
  symlinkSync(f.binDirectory, alias, isWindows() ? 'junction' : 'dir'); f.input.binDirectory = alias;
  const session = await bindGlobalMigration(f.input, () => {}, async () => tables());
  const journalBefore = readFileSync(join(session.runDirectory, 'journal.jsonl'));
  try {
    rmSync(alias); symlinkSync(other, alias, isWindows() ? 'junction' : 'dir');
    expect((await session.engine.preserveAll()).status).toBe('stopped'); expect(() => session.journal.read()).toThrow('alias_changed'); expect(readFileSync(join(session.runDirectory, 'journal.jsonl'))).toEqual(journalBefore); expect(existsSync(f.packageRoot)).toBe(true);
  } finally { expect(() => session.close()).toThrow('alias_changed'); expect(existsSync(f.paths.lock)).toBe(true); }
});
it.skipIf(isWindows())('rejects a redirected prefix bin before creating private run state', { timeout: 60000 }, async () => {
  const f = fixture(), moved = join(f.root, 'redirected-bin'); renameSync(f.binDirectory, moved); symlinkSync(moved, f.binDirectory, 'dir');
  const before = readdirSync(f.paths.root);
  await expect(bindGlobalMigration(f.input, () => {}, async () => tables())).rejects.toThrow('bin_redirect');
  expect(readdirSync(f.paths.root)).toEqual(before); expect(readFileSync(join(moved, 'caveat'), 'utf8')).toBe('fixture old wrapper');
});
it('stops publication when an original changes after the first wrapper and forbids further original mutation', { timeout: 120000 }, async () => {
  const f = fixture(); let armed = false, changed = false;
  const session = await bindGlobalMigration(f.input, () => {}, async () => {
    if (armed && !changed && existsSync(join(f.binDirectory, 'caveat'))) { changed = true; writeFileSync(join(f.paths.root, runName, 'original-package/dist/caveat.js'), 'changed original'); }
    return tables();
  });
  const runName = basename(session.runDirectory);
  try {
    await removeFixtureWorking(session); armed = true;
    expect((await session.shell.install()).status).toBe('unknown'); expect(changed).toBe(true); expect(session.journal.read().status).toBe('unknown');
    expect(existsSync(join(f.binDirectory, 'caveat'))).toBe(true); expect(existsSync(join(f.paths.root, 'shell'))).toBe(false);
    await expect(session.engine.restoreKnown('package')).rejects.toThrow('not_known');
    expect(readFileSync(join(session.runDirectory, 'original-package/dist/caveat.js'), 'utf8')).toBe('changed original');
  } finally { session.close(); }
});
describe('read-only admission and native-v2 independent status', () => {
  it('keeps admission read-only, isolates its returned plan, and consumes preparation only once', { timeout: 120000 }, async () => {
    const f = fixture(), before = readdirSync(f.paths.root), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    expect(readdirSync(f.paths.root)).toEqual(before); expect(existsSync(f.paths.lock)).toBe(false);
    admission.plan.baseline.packageVersion = 'caller mutation';
    try {
      const prepared = await admission.prepare(admission.planSha256);
      expect(prepared.plan.baseline.packageVersion).toBe('0.9.0');
      await expect(admission.prepare(admission.planSha256)).rejects.toThrow('already_attempted');
    } finally { admission.close(); }
  });
  it('rejects a stale plan digest or a non-active pointer without creating run state', { timeout: 60000 }, async () => {
    const f = fixture(), before = readdirSync(f.paths.root), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    try { await expect(admission.prepare('0'.repeat(64))).rejects.toThrow('expected_plan_changed'); expect(readdirSync(f.paths.root)).toEqual(before); }
    finally { admission.close(); }
    const alternate = join(f.paths.root, 'other.json'); writeFileSync(alternate, readFileSync(f.paths.pointer)); f.input.snapshot.pointer = alternate;
    await expect(bindGlobalAdmission(f.input, () => {}, async () => tables())).rejects.toThrow('active_pointer_required');
    expect(existsSync(f.paths.lock)).toBe(false);
  });
  it.skipIf(isWindows())('rejects a writable npm parent before creating private run state', { timeout: 60000 }, async () => {
    const f = fixture(), before = readdirSync(f.paths.root); chmodSync(dirname(dirname(f.input.snapshot.npmAlias)), 0o770);
    await expect(bindGlobalAdmission(f.input, () => {}, async () => tables(), async paths => bindGlobalPathGuard(paths,
      await createPosixGlobalGuard(globalFilesystemNativeSpec(), { user: () => 'fixture-owner',
        group: gid => ({ name: 'shared-workers', gid, members: ['another-user'] }), namedGroup: () => null,
        primaryUsers: () => ({ uids: [process.geteuid!()] }) })))).rejects.toThrow('global_guard_writable_parent');
    expect(readdirSync(f.paths.root)).toEqual(before); expect(existsSync(f.paths.lock)).toBe(false); expect(existsSync(f.packageRoot)).toBe(true);
  });
  it('observes newly appearing external settings without binding their parent', { timeout: 60000 }, async () => {
    const f = fixture(), absent = join(f.profile, 'new-client', 'settings.json'), input = { ...f.input, protectedAbsent: [absent] };
    const admission = await bindGlobalAdmission(input, () => {}, async () => tables());
    try {
      expect(admission.plan.absences).toEqual([]);
      expect(admission.plan.configPaths).toContain(absent);
      mkdirSync(dirname(absent)); writeFileSync(absent, 'third-party');
      await admission.verify();
      expect(admission.configState.records().some(row => row.changes > 0)).toBe(true); expect(existsSync(f.paths.lock)).toBe(false);
    } finally { admission.close(); }
  });
  it('reopens native-v2 status after release and detects a missing wrapper without altering it', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { await removeFixtureWorking(session); expect((await session.shell.install()).status).toBe('installed'); } finally { session.close(); }
    expect(await managedShellStatusCurrent({ userHome: f.profile })).toMatchObject({ native: true, status: 'ready', deployment: { payloadVerified: true } });
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../../apps/cli/dist/caveat.js', import.meta.url)), 'deployment', 'status', '--json'],
      { env: { ...process.env, HOME: f.profile, USERPROFILE: f.profile, CAVEAT_HOME: join(f.profile, 'knowledge'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', GROK_HOME: '', CURSOR_HOME: '' }, encoding: 'utf8', timeout: 60000 });
    expect(cli.status, cli.stderr).toBe(0); expect(JSON.parse(cli.stdout)).toMatchObject({ status: 'ready', payloadVerified: true, shell: { native: true, status: 'ready' } });
    rmSync(join(f.binDirectory, 'caveat'));
    expect(await managedShellStatusCurrent({ userHome: f.profile })).toMatchObject({ native: true, status: 'changed', reason: 'wrapper_identity_or_bytes_changed', deployment: { payloadVerified: true } });
    expect(existsSync(join(f.binDirectory, 'caveat'))).toBe(false);
  });
  it('refuses a changed PATH Node command in the managed shell manifest', { timeout: 120000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
    try { await removeFixtureWorking(session); await session.shell.install(); } finally { session.close(); }
    const file = join(f.paths.root, 'shell/manifest.json'), manifest = JSON.parse(readFileSync(file, 'utf8')); manifest.node.command = 'unapproved-runtime';
    writeFileSync(file, JSON.stringify(manifest) + '\n');
    expect(await managedShellStatusCurrent({ userHome: f.profile })).toMatchObject({ native: true, status: 'unknown', reason: 'native_shell_unconfirmed', deployment: null });
    expect(JSON.parse(readFileSync(file, 'utf8')).node.command).toBe('unapproved-runtime');
  });
});
describe('product migration coordinator', () => {
  it('does not start preparation when the reviewed digest differs', { timeout: 60000 }, async () => {
    const f = fixture(), before = readdirSync(f.paths.root), events: unknown[] = [];
    const result = await coordinateGlobalMigration(f.input, '0'.repeat(64), event => events.push(event), (input, event) => bindGlobalAdmission(input, event, async () => tables()));
    expect(result).toMatchObject({ status: 'stopped', phase: 'admission', runId: null }); expect(readdirSync(f.paths.root)).toEqual(before);
    expect(JSON.stringify(events)).not.toContain(f.root);
  });
  it('retains shell failure details in an unknown terminal result', { timeout: 120000 }, async () => {
    const f = fixture(), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    const result = await coordinateGlobalMigration(f.input, admission.planSha256, () => {}, async () => {
      const base = fixtureCoordinatorAdmission(admission);
      return { ...base, async prepare(digest: string) {
        const session = await base.prepare(digest);
        return { ...session, shell: { ...session.shell, async install() {
          return { status: 'unknown' as const, errorSha256: 'b'.repeat(64), reason: 'fixture-confirmation-failed',
            diagnostic: { path: join(f.paths.root, 'shell') }, shell: session.shell.snapshot(), recovery: 'fresh-known-only-plan-required' as const };
        } } };
      } };
    });
    expect(result).toMatchObject({ status: 'unknown', phase: 'wrappers', errorSha256: 'b'.repeat(64),
      reason: 'fixture-confirmation-failed', diagnostic: { path: join(f.paths.root, 'shell') },
      shell: { recovery: 'fresh-known-only-plan-required' }, recovery: { requiresFreshEvidence: true } });
  });
  it('connects all phases, closes the owning guard, and independently reads installed state', { timeout: 120000 }, async () => {
    const f = fixture(), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables()), events: { sequence: number; phase: string; event: string }[] = [];
    const result = await coordinateGlobalMigration(f.input, admission.planSha256, event => events.push(event), async () => fixtureCoordinatorAdmission(admission));
    expect(result).toMatchObject({ status: 'completed', existingProcessOperations: 0, privilegeElevation: false });
    expect(events.map(row => row.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(events.at(-1)).toMatchObject({ phase: 'terminal', event: 'completed' }); expect(existsSync(f.paths.lock)).toBe(false);
    expect(await managedShellStatusCurrent({ userHome: f.profile })).toMatchObject({ status: 'ready' });
    const inspected = await inspectGlobalMigrationRecovery(join(f.paths.root, result.runId!), admission.planSha256);
    expect(inspected).toMatchObject({ status: 'observed', journalStatus: 'complete', executionPermission: false });
  });
});

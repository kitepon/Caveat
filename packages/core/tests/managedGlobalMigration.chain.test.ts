import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, symlinkSync, linkSync, renameSync, statSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { recoverGlobalMigration } from '../src/managedGlobalRecoveryExecution.js';
import { withGlobalRecoveryAttemptEvidence } from '../src/managedGlobalRecoveryAttempt.js';
import { planGlobalRecoveryWithCollector } from '../src/managedGlobalRecoveryChain.js';
import { globalRecoveryConfigPaths } from '../src/managedGlobalRecoveryConfig.js';
import { parseGlobalMutationJournal } from '../src/managedGlobalJournal.js';
import { coordinateGlobalMigration } from '../src/managedGlobalCoordinator.js';
import { bindGlobalAdmission, bindGlobalMigration } from '../src/managedGlobalMigration.js';
import { stageManagedDeployment, activateManagedDeployment } from '../src/managedDeployment.js';
import { isWindows } from '../src/platform.js';
import { inspectGlobalMigrationRecovery, withGlobalMigrationEvidence } from '../src/managedGlobalRecovery.js';
import { prepareGlobalShellInstallation } from '../src/managedGlobalShell.js';
import { runOwnedGlobalNpm } from '../src/managedGlobalNpm.js';
import { sha, tables, fixture, removeFixtureWorking, fixtureCoordinatorAdmission, recoveryFixture, assertRecoveryEvidence, partialRecovery, savedRecoveryFiles } from './fixtures/managedGlobalMigration.js';

it('rechecks absent installer lock after the planning process probe without removing a new lock', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), unchanged = savedRecoveryFiles(r.attempt), before = readdirSync(r.f.paths.root), lock = Buffer.from('foreign installer');
  const result = await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => { writeFileSync(r.f.paths.lock, lock, { mode: 0o600 }); return tables(); });
  expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readFileSync(r.f.paths.lock)).toEqual(lock);
  expect(readdirSync(r.f.paths.root).filter(name => name !== 'installer.lock')).toEqual(before); unchanged(); r.unchanged();
});
it('shares bounded file and byte budgets across recovery source reads', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), before = readdirSync(r.f.paths.root), unchanged = savedRecoveryFiles(r.attempt);
  for (const budget of [{ files: 256, bytes: 0 }, { files: 0, bytes: 64 * 1024 * 1024 }]) {
    let reached = false;
    await expect(withGlobalRecoveryAttemptEvidence(r.attempt, r.session.planSha256, async () => { reached = true; }, budget)).rejects.toThrow('chain_evidence_bound');
    expect(reached).toBe(false);
  }
  expect(readdirSync(r.f.paths.root)).toEqual(before); unchanged(); r.unchanged();
});
it('refuses an unknown ancestor intent despite a confirmed immediate recovery journal', { timeout: 180000 }, async () => {
  const r = await partialRecovery(), file = join(r.session.runDirectory, 'journal.jsonl'), j = parseGlobalMutationJournal(readFileSync(file), r.session.planSha256);
  const intent = JSON.stringify({ sequence: j.nextSequence, previousSha256: j.lastSha256, kind: 'intent', step: 'interrupted', operation: 'restore', stateSha256: 'a'.repeat(64) }) + '\n';
  appendFileSync(file, intent); appendFileSync(file, JSON.stringify({ sequence: j.nextSequence + 1, previousSha256: sha(Buffer.from(intent)), kind: 'result', step: 'interrupted', operation: 'restore', stateSha256: null, outcome: 'unknown' }) + '\n');
  const before = readdirSync(r.f.paths.root), ancestor = readFileSync(file), unchanged = savedRecoveryFiles(r.attempt);
  const result = await planGlobalRecoveryWithCollector(r.attempt, r.session.planSha256, async () => tables());
  expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readdirSync(r.f.paths.root)).toEqual(before); expect(readFileSync(file)).toEqual(ancestor); unchanged();
});
it('rechecks a migration-source vacant leaf after the fresh planning probe', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup'), before = readdirSync(r.f.paths.root), leaf = join(r.f.binDirectory, 'caveat'), bytes = Buffer.from('foreign leaf');
  const result = await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, async () => { writeFileSync(leaf, bytes, { mode: 0o600 }); return tables(); });
  expect(result).toMatchObject({ status: 'stopped', filesystemWrites: 0 }); expect(readFileSync(leaf)).toEqual(bytes); expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
});
it('binds native original seed identity to the reviewed plan despite self-consistent replacement hashes', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup'), j = parseGlobalMutationJournal(readFileSync(join(r.session.runDirectory, 'journal.jsonl')), r.session.planSha256);
  const originalName = 'originals-' + j.header.runId + '.json', originalPath = join(r.session.runDirectory, originalName), seed = JSON.parse(readFileSync(originalPath, 'utf8'));
  seed.objects[0].rows[0].identity.ino = '987654321'; const seedBytes = Buffer.from(JSON.stringify(seed) + '\n'); writeFileSync(originalPath, seedBytes);
  const changed = new Map<number, string>();
  for (const row of j.records) if (row.kind === 'result') {
    const file = join(r.session.runDirectory, 'state-' + j.header.runId + '-' + row.sequence + '.json'), state = JSON.parse(readFileSync(file, 'utf8'));
    state.manifest.originalEvidence = { name: originalName, bytes: seedBytes.length, sha256: sha(seedBytes) };
    state.manifest.objects[0].rows[0].identity.ino = '987654321'; state.manifest.objects[0].stateSha256 = sha(Buffer.from(JSON.stringify(state.manifest.objects[0].rows)));
    const bytes = Buffer.from(JSON.stringify(state) + '\n'); writeFileSync(file, bytes); changed.set(row.sequence, sha(bytes));
  }
  let previous = JSON.stringify(j.header) + '\n', encoded = previous;
  for (const original of j.records) { const row = { ...original, previousSha256: sha(Buffer.from(previous)), ...(changed.has(original.sequence) ? { stateSha256: changed.get(original.sequence) } : {}) }; previous = JSON.stringify(row) + '\n'; encoded += previous; }
  writeFileSync(join(r.session.runDirectory, 'journal.jsonl'), encoded); const before = readdirSync(r.f.paths.root), sourceBytes = readFileSync(join(r.session.runDirectory, 'journal.jsonl')); let reached = false;
  await expect(withGlobalMigrationEvidence(r.session.runDirectory, r.session.planSha256, async () => { reached = true; })).rejects.toThrow('original_seed_unbound');
  expect(reached).toBe(false); expect(readdirSync(r.f.paths.root)).toEqual(before); expect(readFileSync(join(r.session.runDirectory, 'journal.jsonl'))).toEqual(sourceBytes);
});
for (const kind of ['working', 'wrapper'] as const) it('rejects self-consistent ' + kind + ' content hashes not bound to the approved source', { timeout: 180000 }, async () => {
  const r = await recoveryFixture(kind === 'working' ? 'working' : 'installed');
  const journalPath = join(r.session.runDirectory, 'journal.jsonl'), j = parseGlobalMutationJournal(readFileSync(journalPath), r.session.planSha256);
  const changed = new Map<number, string>();
  for (const row of j.records) if (row.kind === 'result') {
    const file = join(r.session.runDirectory, 'state-' + j.header.runId + '-' + row.sequence + '.json'), state = JSON.parse(readFileSync(file, 'utf8'));
    const target = kind === 'working' ? state.manifest.objects.flatMap((object: any) => object.working?.rows ?? []).find((entry: any) => entry.identity.kind === 'file')
      : state.shell?.files[0]?.rows?.[0];
    if (!target) continue;
    target.identity.contentSha256 = '1'.repeat(64);
    const bytes = Buffer.from(JSON.stringify(state) + '\n'); writeFileSync(file, bytes); changed.set(row.sequence, sha(bytes));
  }
  expect(changed.size).toBeGreaterThan(0);
  let previous = JSON.stringify(j.header) + '\n', encoded = previous;
  for (const original of j.records) {
    const row = { ...original, previousSha256: sha(Buffer.from(previous)), ...(changed.has(original.sequence) ? { stateSha256: changed.get(original.sequence) } : {}) };
    previous = JSON.stringify(row) + '\n'; encoded += previous;
  }
  writeFileSync(journalPath, encoded); const before = readdirSync(r.f.paths.root); let reached = false;
  await expect(withGlobalMigrationEvidence(r.session.runDirectory, r.session.planSha256, async () => { reached = true; })).rejects.toThrow(kind === 'working' ? 'working_content_unbound' : 'wrapper_content_unbound');
  expect(reached).toBe(false); expect(readdirSync(r.f.paths.root)).toEqual(before); expect(readFileSync(journalPath, 'utf8')).toBe(encoded);
});
it('keeps confirmed npm-after state recoverable when a bound consumer appears after child close', { timeout: 180000 }, async () => {
  const f = fixture(); let closed = false;
  const collect = async () => {
    const value = tables();
    if (closed) {
      const row = { ...value.before[0]!, pid: process.pid + 123, birth: 'after-npm-consumer', argv: [process.execPath, join(f.packageRoot, 'dist/caveat.js')] };
      value.before.push(row); value.after.push(structuredClone(row));
    }
    return value;
  };
  const session = await bindGlobalMigration(f.input, () => {}, collect), run = session.runDirectory, digest = session.planSha256;
  try {
    expect((await session.engine.preserveAll()).status).toBe('preserved');
    expect((await session.engine.createWorkingCopies()).status).toBe('working');
    const result = await session.engine.uninstallWorking(async () => {
      const receipt = await runOwnedGlobalNpm(process.execPath, ['-e', 'for(const p of process.argv.slice(1))require("node:fs").rmSync(p,{recursive:true})',
        ...session.engine.manifest().objects.map(row => join(row.directory, row.name))], run, {}, () => {});
      closed = true; return receipt;
    });
    expect(result).toMatchObject({ status: 'stopped', recovery: 'fresh-known-only-plan-required' });
    expect(session.journal.read().status).toBe('ready');
    expect(session.journal.read().records.at(-1)).toMatchObject({ kind: 'result', step: 'npm-uninstall', outcome: 'confirmed' });
  } finally { session.close(); }
  const fresh = await planGlobalRecoveryWithCollector(run, digest, async () => tables());
  expect(fresh.status).toBe('ready');
  expect((await recoverGlobalMigration(run, digest, fresh.evidenceSha256!, () => {}, async () => tables())).status).toBe('restored');
});
it('records a known wrapper placement when a read-only runtime post-check fails', { timeout: 180000 }, async () => {
  const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables()); let calls = 0;
  try {
    await removeFixtureWorking(session);
    const shell = prepareGlobalShellInstallation(session.guard, session.journal, session.engine, session.runDirectory, f.paths.root, session.plan.shellPlan,
      async () => { if (++calls === 2) throw Object.assign(Error('fixture read-only runtime drift'), { readOnlyCheckFailed: true }); await session.engine.verifyCurrent(); },
      session.plan.baseline.node);
    expect((await shell.install()).status).toBe('stopped');
    expect(shell.snapshot().files[0]!.status).toBe('installed');
    expect(session.journal.read().status).toBe('ready');
    expect(session.journal.read().records.at(-1)).toMatchObject({ kind: 'result', outcome: 'confirmed' });
  } finally { session.close(); }
  const fresh = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => tables());
  expect(fresh.status).toBe('ready');
  expect((await recoverGlobalMigration(session.runDirectory, session.planSha256, fresh.evidenceSha256!, () => {}, async () => tables())).status).toBe('restored');
});
for (const changed of ['protected-after-A', 'other-global', 'owned-wrapper'] as const) it('freshly binds Mac verify-unknown recovery after ' + changed, { timeout: 180000 }, async () => {
  const mac = JSON.parse(readFileSync(new URL('./fixtures/globalRecovery/macos-unknown-verify.json', import.meta.url), 'utf8'));
  const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables());
  try {
    await removeFixtureWorking(session);
    const shell = prepareGlobalShellInstallation(session.guard, session.journal, session.engine, session.runDirectory,
      f.paths.root, session.plan.shellPlan, async () => {
        if (existsSync(join(f.paths.root, 'shell'))) throw Error('fixture legacy post-publication verify failure');
        await session.engine.verifyCurrent();
      }, session.plan.baseline.node);
    expect((await shell.install()).status).toBe('unknown');
    expect(session.journal.read().records.at(-1)).toMatchObject({ kind: mac.diagnostic.journal.lastEvent.kind,
      step: mac.diagnostic.journal.lastEvent.step, operation: mac.diagnostic.journal.lastEvent.operation,
      outcome: mac.diagnostic.journal.lastEvent.outcome });
  } finally { session.close(); }
  if (changed === 'protected-after-A') {
    const staged = stageManagedDeployment(join(f.root, 'managed-source'), { userHome: f.profile });
    activateManagedDeployment(staged.release, { userHome: f.profile });
    appendFileSync(f.config, ' ');
  } else if (changed === 'other-global') appendFileSync(join(f.globalRoot, 'other/index.js'), '// updated');
  else appendFileSync(join(f.binDirectory, 'caveat'), 'changed owned wrapper');
  const before = readdirSync(f.paths.root), unchanged = savedRecoveryFiles(session.runDirectory);
  let probes = 0;
  const result = await planGlobalRecoveryWithCollector(session.runDirectory, session.planSha256, async () => { probes++; return tables(); });
  expect(result.status).toBe(changed === 'owned-wrapper' ? 'stopped' : 'ready');
  expect(probes).toBeGreaterThan(0);
  expect(result.processAssessment).not.toBeNull();
  expect(result).toMatchObject({ filesystemWrites: 0, existingProcessOperations: 0, executionPermission: false });
  expect(readdirSync(f.paths.root)).toEqual(before); unchanged();
});
for (const changed of ['owned-pointer', 'other-global'] as const) it('requires a new recovery digest after fresh ' + changed + ' changes', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup'), before = readdirSync(r.f.paths.root);
  if (changed === 'owned-pointer') appendFileSync(r.f.paths.pointer, ' ');
  else appendFileSync(join(r.f.globalRoot, 'other/index.js'), '// new content');
  const rejected = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, async () => tables());
  expect(rejected).toMatchObject({ status: 'stopped', filesystemWrites: 0, runId: null });
  const fresh = await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, async () => tables());
  expect(fresh.status).toBe('ready'); assertRecoveryEvidence(fresh); expect(fresh.evidenceSha256).not.toBe(r.evidenceSha256);
  expect(readdirSync(r.f.paths.root)).toEqual(before); r.unchanged();
  const protectedBytes = readFileSync(r.f.config), otherBytes = readFileSync(join(r.f.globalRoot, 'other/index.js'));
  expect((await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, fresh.evidenceSha256, () => {}, async () => tables())).status).toBe('restored');
  expect(readFileSync(r.f.config)).toEqual(protectedBytes); expect(readFileSync(join(r.f.globalRoot, 'other/index.js'))).toEqual(otherBytes); r.unchanged();
});
it('observes third-party config changes during independent recovery readback', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup');
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.phase === 'readback' && event.event === 'issued') appendFileSync(r.f.config, 'changed after close');
  }, async () => tables());
  expect(result).toMatchObject({ status: 'restored', phase: 'readback', configObservations: [expect.objectContaining({ changes: 1 })] });
  expect(readFileSync(r.f.config, 'utf8')).toContain('changed after close'); r.unchanged();
});
it('preserves stopped object diagnostics when its process observation fails', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('installed'); appendFileSync(join(r.f.binDirectory, 'caveat'), 'changed');
  const result = await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, async () => { throw Error('fixture process observation unavailable'); });
  expect(result).toMatchObject({ status: 'stopped', reason: 'global_recovery_current_state_unconfirmed',
    currentObjects: 'not-confirmed', filesystemWrites: 0, existingProcessOperations: 0 });
  expect(result.processAssessment).not.toBeNull(); r.unchanged();
});
it('includes a protected writer PID and parent in an object-stopped recovery plan', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('installed'); appendFileSync(join(r.f.binDirectory, 'caveat'), 'changed');
  const result = await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, async () => {
    const value = tables(), stat = statSync(r.f.config, { bigint: true });
    const writer = { ...value.before[0]!, pid: process.pid + 123, ppid: process.pid, birth: 'fixture-config-writer',
      argv: [process.execPath, 'fixture-client'], openWriters: [{ dev: String(stat.dev), ino: String(stat.ino) }] };
    value.before.push(writer); value.after.push(structuredClone(writer)); return value;
  });
  expect(result).toMatchObject({ status: 'stopped', reason: 'global_recovery_current_state_unconfirmed',
    processAssessment: { status: 'stopped', writers: 1, records: [expect.objectContaining({ pid: process.pid + 123,
      parentPid: process.pid, parentApp: expect.any(String), reason: 'protected_file_open_writer', protectedPaths: [r.f.config] })] } });
  r.unchanged();
});
it('keeps the recovery digest stable across external settings edits and records edits during plan, intent and readback', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup'), content = Buffer.from('{"thirdParty":true}\n');
  writeFileSync(r.f.config, content);
  const fresh = await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, async () => {
    appendFileSync(r.f.config, ' '); return tables();
  });
  expect(fresh).toMatchObject({ status: 'ready', evidenceSha256: r.evidenceSha256, configObservations: [expect.objectContaining({ changes: 1 })] });
  let updates = 0;
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.event === 'intent-persisted') { appendFileSync(r.f.config, ' '); updates++; }
    if (event.phase === 'readback' && event.event === 'issued') { writeFileSync(r.f.config, content); updates++; }
  }, async () => tables());
  expect(result).toMatchObject({ status: 'restored', phase: 'readback', configObservations: [expect.objectContaining({ changes: updates })] });
  expect(updates).toBeGreaterThan(1); expect(readFileSync(r.f.config)).toEqual(content); r.unchanged();
  expect(JSON.stringify(result.configObservations)).not.toContain(r.f.root);
});
it.each(['absent', 'appeared', 'replaced'] as const)('observes an external setting that is %s without mutating its name or contents', { timeout: 180000 }, async kind => {
  const r = await recoveryFixture('backup', f => {
    if (kind === 'appeared') { const path = join(f.profile, 'new-config.json'); (f.input as typeof f.input & { protectedAbsent: string[] }).protectedAbsent = [path]; }
  });
  const file = kind === 'appeared' ? join(r.f.profile, 'new-config.json') : r.f.config;
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.event !== 'intent-persisted') return;
    if (kind === 'absent') rmSync(file, { force: true });
    else if (kind === 'appeared') writeFileSync(file, 'third party', { mode: 0o600 });
    else { const temp = file + '.third-party'; writeFileSync(temp, 'atomic third party', { mode: 0o600 }); renameSync(temp, file); }
  }, async () => tables());
  expect(result).toMatchObject({ status: 'restored' });
  expect(result.configObservations.some(row => row.changes > 0)).toBe(true);
  if (kind === 'absent') expect(existsSync(file)).toBe(false);
  else expect(readFileSync(file, 'utf8')).toBe(kind === 'appeared' ? 'third party' : 'atomic third party');
  r.unchanged();
});
it('records Claude Code writers as observations in a real recovery scope', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup', f => {
    const file = join(f.profile, '.claude.json'); renameSync(f.config, file);
    f.input.snapshot.protectedFiles = f.input.snapshot.protectedFiles.map(path => path === f.config ? file : path);
    f.input.snapshot.pins = f.input.snapshot.pins.map(row => row.file === f.config ? { ...row, file } : row); f.config = file;
  });
  const collect = async () => {
    const value = tables(), stat = statSync(r.f.config, { bigint: true });
    const code = { ...value.before[0]!, pid: process.pid + 123, ppid: process.pid, birth: 'fixture-Code',
      executable: { path: '/usr/bin/claude', dev: '1', ino: '2' }, argv: ['claude', '--resume'], claudeConfig: { dev: String(stat.dev), ino: String(stat.ino) } };
    value.before.push(code); value.after.push(structuredClone(code)); return value;
  };
  expect(await planGlobalRecoveryWithCollector(r.session.runDirectory, r.session.planSha256, collect)).toMatchObject({ status: 'ready',
    processAssessment: { writers: 0, records: [{ classification: 'observation', reason: 'claude_config_writer', resolution: { action: 'observe' } }] } });
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, () => {}, collect);
  expect(result).toMatchObject({ status: 'restored', configObservations: [expect.objectContaining({ writerPids: [process.pid + 123] })] }); r.unchanged();
});
it.each(['hardlink', 'symlink'] as const)('refuses a third-party config %s to a recovery mutation object after intent', { timeout: 180000 }, async kind => {
  if (kind === 'symlink' && isWindows()) return; // Windows file symlinks require an unrelated host privilege.
  const r = await recoveryFixture('backup'), original = join(r.session.runDirectory, 'original-package/package.json'); let linked = false;
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.event !== 'intent-persisted' || linked) return;
    rmSync(r.f.config); (kind === 'hardlink' ? linkSync : symlinkSync)(original, r.f.config); linked = true;
  }, async () => tables());
  expect(linked).toBe(true); expect(result).toMatchObject({ status: 'unknown' }); expect(existsSync(r.f.packageRoot)).toBe(false); r.unchanged();
});
it('still refuses active pointer changes during independent recovery readback', { timeout: 180000 }, async () => {
  const r = await recoveryFixture('backup');
  const result = await recoverGlobalMigration(r.session.runDirectory, r.session.planSha256, r.evidenceSha256, event => {
    if (event.phase === 'readback' && event.event === 'issued') appendFileSync(r.f.paths.pointer, ' ');
  }, async () => tables());
  expect(result).toMatchObject({ status: 'unknown', phase: 'readback' }); r.unchanged();
});
describe('migration external client-setting observations', () => {
  it('admits Claude Code config writers and preserves the reviewed digest across external edits', { timeout: 120000 }, async () => {
    const f = fixture(), file = join(f.profile, '.claude.json'); renameSync(f.config, file);
    f.input.snapshot.protectedFiles = f.input.snapshot.protectedFiles.map(path => path === f.config ? file : path);
    f.input.snapshot.pins = f.input.snapshot.pins.map(row => row.file === f.config ? { ...row, file } : row);
    const collect = async () => {
      const data = tables(), st = statSync(file, { bigint: true });
      const code = { ...data.before[0]!, pid: process.pid + 123, birth: 'fixture-Code',
        executable: { path: '/usr/bin/claude', dev: '1', ino: '2' }, argv: ['claude', '--resume'], claudeConfig: { dev: String(st.dev), ino: String(st.ino) } };
      data.before.push(code); data.after.push(structuredClone(code)); return data;
    };
    const admission = await bindGlobalAdmission(f.input, () => {}, collect), digest = admission.planSha256;
    expect(admission.plan.schema).toBe('caveat.global_migration_plan.v2');
    expect(admission.plan.baseline.protectedFiles.map(row => row.file)).not.toContain(file);
    expect(admission.processAssessment()).toMatchObject({ status: 'ready', writers: 0,
      records: [{ classification: 'observation', reason: 'claude_config_writer', resolution: { action: 'observe' } }] });
    admission.close(); appendFileSync(file, ' ');
    const fresh = await bindGlobalAdmission(f.input, () => {}, collect);
    expect(fresh.planSha256).toBe(digest);
    const result = await coordinateGlobalMigration(f.input, digest, event => {
      if (event.phase === 'working-copy' || event.phase === 'readback') appendFileSync(file, ' ');
    }, async () => fixtureCoordinatorAdmission(fresh));
    expect(result).toMatchObject({ status: 'completed', phase: 'readback' });
    expect(result.configObservations.some(row => row.changes > 0 && row.writerPids.includes(process.pid + 123))).toBe(true);
    expect(JSON.stringify(result.configObservations)).not.toContain(f.root);
  });
  it.each(['pointer', 'package', 'npm', 'other-global'] as const)('keeps owned %s changes strict', { timeout: 60000 }, async kind => {
    const f = fixture(), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
    try {
      const file = kind === 'pointer' ? f.paths.pointer : kind === 'package' ? join(f.packageRoot, 'package.json')
        : kind === 'npm' ? f.input.snapshot.npmAlias : join(f.globalRoot, 'other/index.js');
      if (isWindows() && kind === 'pointer') {
        const before = readFileSync(file); let denied: unknown;
        try { appendFileSync(file, ' '); } catch (error) { denied = error; }
        expect(denied).toMatchObject({ code: expect.stringMatching(/^(EBUSY|EACCES|EPERM)$/) });
        expect(readFileSync(file)).toEqual(before); await admission.verify();
      } else {
        appendFileSync(file, ' ');
        await expect(admission.prepare(admission.planSha256)).rejects.toThrow();
      }
      expect(existsSync(f.paths.lock)).toBe(false);
    } finally { admission.close(); }
  });
  it('rejects a client-config hardlink into an owned mutation object', { timeout: 60000 }, async () => {
    const f = fixture(); rmSync(f.config); linkSync(join(f.packageRoot, 'package.json'), f.config);
    f.input.snapshot.pins = f.input.snapshot.pins.map(row => row.file === f.config ? { ...row, sha256: sha(readFileSync(f.config)) } : row);
    await expect(bindGlobalAdmission(f.input, () => {}, async () => tables())).rejects.toThrow('global_migration_config_mutation_identity');
    expect(existsSync(f.paths.lock)).toBe(false);
  });
  it('reads persisted v1 migration plans without adding v2 fields or changing evidence', { timeout: 60000 }, async () => {
    const f = fixture(), session = await bindGlobalMigration(f.input, () => {}, async () => tables()); session.close();
    const directory = session.runDirectory, file = join(directory, 'plan.json');
    const oldDigest = session.planSha256, plan = JSON.parse(readFileSync(file, 'utf8'));
    plan.schema = 'caveat.global_migration_plan.v1'; delete plan.configPaths;
    const digest = sha(Buffer.from(JSON.stringify(plan))); writeFileSync(file, JSON.stringify(plan) + '\n');
    for (const name of readdirSync(directory).filter(name => name !== 'plan.json' && /\.jsonl?$/.test(name))) {
      const path = join(directory, name); writeFileSync(path, readFileSync(path, 'utf8').replaceAll(oldDigest, digest));
    }
    const before = readdirSync(directory).map(name => ({ name, bytes: readFileSync(join(directory, name)) }));
    expect(await inspectGlobalMigrationRecovery(directory, digest)).toMatchObject({ status: 'observed', reason: 'no_recorded_mutation' });
    for (const row of before) expect(readFileSync(join(directory, row.name))).toEqual(row.bytes);
  });
});
it.each(['consumer', 'open-writer', 'npm-writer'] as const)('migration still stops an actual %s', { timeout: 60000 }, async kind => {
  const f = fixture(), file = join(f.profile, '.claude.json'); renameSync(f.config, file);
  f.input.snapshot.protectedFiles = f.input.snapshot.protectedFiles.map(path => path === f.config ? file : path);
  f.input.snapshot.pins = f.input.snapshot.pins.map(row => row.file === f.config ? { ...row, file } : row);
  const collect = async () => {
    const data = tables(kind === 'npm-writer'), st = statSync(file, { bigint: true });
    if (kind !== 'npm-writer') {
      const code = { ...data.before[0]!, pid: process.pid + 123, birth: 'fixture-Code',
        executable: { path: '/usr/bin/claude', dev: '1', ino: '2' },
        argv: kind === 'consumer' ? ['claude', join(f.packageRoot, 'dist/caveat.js')] : ['claude', '--resume'],
        claudeConfig: { dev: String(st.dev), ino: String(st.ino) },
        openWriters: kind === 'open-writer' ? [{ dev: String(st.dev), ino: String(st.ino) }] : [] };
      data.before.push(code); data.after.push(structuredClone(code));
    }
    return data;
  };
  await expect(bindGlobalAdmission(f.input, () => {}, collect)).rejects.toMatchObject({ message: 'global_migration_process_preflight_stopped',
    preflight: { status: 'stopped' }, configObservations: expect.any(Array) });
  const result = await coordinateGlobalMigration(f.input, '0'.repeat(64), () => {}, (input, emit) => bindGlobalAdmission(input, emit, collect));
  expect(result.status).toBe('stopped'); expect(result.configObservations).toHaveLength(1);
  expect(existsSync(f.paths.lock)).toBe(false);
});
it('stops an external config replaced with a hardlink into an owned object after planning', { timeout: 60000 }, async () => {
  const f = fixture(), admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
  try {
    rmSync(f.config); linkSync(join(f.packageRoot, 'package.json'), f.config);
    await expect(admission.prepare(admission.planSha256)).rejects.toThrow('global_migration_config_mutation_identity');
    expect(existsSync(f.paths.lock)).toBe(false);
  } finally { admission.close(); }
});
it('observes external alias retargeting without changing the admitted v2 path scope', { timeout: 60000 }, async () => {
  const f = fixture(), first = join(f.profile, 'first-config'), second = join(f.profile, 'second-config');
  mkdirSync(first); mkdirSync(second); rmSync(f.config); symlinkSync(first, f.config, isWindows() ? 'junction' : 'dir');
  const admission = await bindGlobalAdmission(f.input, () => {}, async () => tables());
  try {
    rmSync(f.config); symlinkSync(second, f.config, isWindows() ? 'junction' : 'dir');
    await admission.verify();
    expect(globalRecoveryConfigPaths(admission.plan)).toEqual(admission.plan.configPaths);
    expect(admission.configState.records().some(row => row.changes > 0)).toBe(true);
    const bad = structuredClone(admission.plan); bad.configPaths = [f.paths.pointer];
    expect(() => globalRecoveryConfigPaths(bad)).toThrow('global_config_owned_scope');
  } finally { admission.close(); }
});

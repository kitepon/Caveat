import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CursorToolFailure } from '@caveat/core';

/** Cursor's stop-signal state. Shared with the stop dedupe key in the same directory. */
export const CURSOR_STOP_STATE_DIR = 'cursor-stop-state';

const KEPT_FAILURES = 10;
const COMPACT_BYTES = 64 * 1024;
const MAX_FIELD_LENGTH = 300;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

function failurePath(caveatHome: string, sessionId: string): string {
  const id = sessionId.replace(/[^A-Za-z0-9_-]/g, '') || '_unknown';
  return join(caveatHome, CURSOR_STOP_STATE_DIR, `${id}.failures.jsonl`);
}

const clip = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_LENGTH);

/** One appended line per failure, so parallel hooks never rewrite each other. */
export function recordCursorFailure(caveatHome: string, sessionId: string, failure: CursorToolFailure): void {
  mkdirSync(join(caveatHome, CURSOR_STOP_STATE_DIR), { recursive: true, mode: 0o700 });
  appendFileSync(
    failurePath(caveatHome, sessionId),
    `${JSON.stringify({ topic: clip(failure.topic), error: clip(failure.error) })}\n`,
    { encoding: 'utf-8', mode: 0o600 },
  );
}

/** Latest distinct failures of a session, oldest first. */
export function readCursorFailures(caveatHome: string, sessionId: string): CursorToolFailure[] {
  const path = failurePath(caveatHome, sessionId);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const latest = new Map<string, CursorToolFailure>();
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let value: Partial<CursorToolFailure>;
    try { value = JSON.parse(line) as Partial<CursorToolFailure>; } catch { continue; }
    if (typeof value?.topic !== 'string' || typeof value.error !== 'string') continue;
    latest.delete(line);
    latest.set(line, { topic: value.topic, error: value.error });
  }
  if (Buffer.byteLength(raw) > COMPACT_BYTES) {
    const kept = [...latest.keys()].slice(-KEPT_FAILURES);
    writeFileSync(path, `${kept.join('\n')}\n`, { encoding: 'utf-8', mode: 0o600 });
  }
  return [...latest.values()].slice(-KEPT_FAILURES);
}

/** Ends the files of sessions that never reach `stop` (headless runs). At most once a day. */
export function sweepCursorStopState(caveatHome: string, now: number = Date.now()): void {
  const dir = join(caveatHome, CURSOR_STOP_STATE_DIR);
  const marker = join(dir, '.last-sweep');
  const ageOf = (path: string): number => now - statSync(path).mtimeMs;
  try {
    if (ageOf(marker) < SWEEP_INTERVAL_MS) return;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry === '.last-sweep') continue;
    const path = join(dir, entry);
    try {
      if (ageOf(path) > STALE_MS) unlinkSync(path);
    } catch (error: unknown) {
      // A parallel sweep may have removed it first.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  writeFileSync(marker, '', { encoding: 'utf-8', mode: 0o600 });
}

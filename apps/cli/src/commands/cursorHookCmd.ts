import { usesManagedGuidance } from '@caveat/core';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  hasAnyStruggleSignal,
  maybeSweepPendingDirs,
  readCursorSessionSignals,
  stopReminderText,
  toolErrorReminderText,
  userPromptSubmitReminderText,
  type CursorToolFailure,
  type SessionSignals,
} from '@caveat/core';
import {
  CURSOR_STOP_STATE_DIR,
  readCursorFailures,
  recordCursorFailure,
  sweepCursorStopState,
} from '../cursorStopState.js';
import { maybeTriggerAutoReindex } from '../autoReindexTrigger.js';
import { maybeTriggerAutoSync } from '../autoSyncTrigger.js';
import { maybeTriggerRuntimeErrorReport } from '../runtimeErrorReportTrigger.js';
import { detectCursorHookInstallation } from '../cursorInstall.js';
import { prepareSessionDelivery } from '../hookDelivery.js';
import {
  acknowledgeSessionReminders,
  buildContextSafely,
  emitHookContext,
  errorMessage,
  extractToolResponseText,
  parsePayload,
  peekForSession,
  queueStopForSession,
  readStdin,
  searchCaveatsSafely,
  type HookHost,
} from '../hookShared.js';

export type CursorHookName =
  | 'user-prompt-submit'
  | 'post-tool-use'
  | 'stop'
  | 'diagnostics';

const CURSOR_HOST: HookHost = {
  agent: 'cursor',
  stderrTag: 'caveat:cursor-hook',
  errorCode: 'CAVEAT.CURSOR_HOOK_FAILED',
  stopStateDir: CURSOR_STOP_STATE_DIR,
  stopDedupeKey: 'cursor-stop-reminder',
};

export function cursorContextOutput(text: string): string {
  return JSON.stringify({ additional_context: text });
}

function cursorSessionId(payload: Record<string, unknown>): string {
  for (const key of ['conversation_id', 'session_id', 'sessionId']) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '_unknown';
}

function cursorPrompt(payload: Record<string, unknown>): string {
  return typeof payload.prompt === 'string' ? payload.prompt : '';
}

function isCursorToolError(payload: Record<string, unknown>): boolean {
  if (payload.hook_event_name === 'postToolUseFailure') return true;
  if (payload.is_error === true) return true;
  if (typeof payload.error === 'string' && payload.error.length > 0) return true;
  const resp = payload.tool_response ?? payload.toolResponse;
  if (resp !== null && typeof resp === 'object' && !Array.isArray(resp)) {
    if ((resp as Record<string, unknown>).is_error === true) return true;
  }
  return false;
}

function outputText(value: unknown): string {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed !== null && typeof parsed === 'object') return extractToolResponseText(parsed);
    } catch { /* plain text */ }
  }
  return extractToolResponseText(value);
}

/** The command or target of a failed call, and whatever text Cursor reported for it. */
export function cursorToolFailure(payload: Record<string, unknown>): CursorToolFailure {
  const input = payload.tool_input;
  const record = input !== null && typeof input === 'object' ? input as Record<string, unknown> : {};
  const topic = [record.command, record.path ?? record.file_path, record.query ?? record.search_term]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ');
  const error = [payload.error_message, payload.error, payload.tool_output, payload.tool_response ?? payload.toolResponse]
    .map(outputText)
    .filter(Boolean)
    .join(' ');
  return { topic, error };
}

function withStopState(what: string, operation: () => void): void {
  try {
    operation();
  } catch (err: unknown) {
    process.stderr.write(`[caveat:cursor-hook] ${what} error: ${errorMessage(err)}\n`);
  }
}

function loadSignalsSafely(path: string, failures: CursorToolFailure[]): SessionSignals | null {
  try {
    return readCursorSessionSignals(path, failures);
  } catch (err: unknown) {
    process.stderr.write(`[caveat:cursor-hook] transcript read error: ${errorMessage(err)}\n`);
    return null;
  }
}

function runDiagnostics(cursorDir = join(homedir(), '.cursor')): void {
  const installation = detectCursorHookInstallation(cursorDir);
  process.stdout.write(`${JSON.stringify({
    installation: installation.installation,
    cursorDir,
    hooksPath: installation.hooksPath,
    installedHooks: installation.hooks,
  }, null, 2)}\n`);
}

export async function runCursorHook(name: CursorHookName, arg?: string): Promise<void> {
  if (name === 'diagnostics') {
    runDiagnostics(arg);
    return;
  }

  let raw = '';
  try {
    raw = await readStdin();
  } catch (err: unknown) {
    process.stderr.write(`[caveat:cursor-hook] stdin read error: ${errorMessage(err)}\n`);
    process.exit(0);
  }
  const payload = parsePayload(CURSOR_HOST, raw);
  const sessionId = cursorSessionId(payload);
  const pending = name === 'stop' ? null : peekForSession(CURSOR_HOST, sessionId);
  const contexts = pending?.contexts ?? [];

  const deliver = async (): Promise<void> => {
    const ctx = buildContextSafely(CURSOR_HOST);
    if (!ctx) return;
    try {
      const prepared = prepareSessionDelivery(ctx.caveatHome, sessionId, contexts);
      const sent = prepared.texts.length === 0 || await emitHookContext(CURSOR_HOST, `${cursorContextOutput(prepared.texts.join('\n\n'))}\n`);
      if (sent) {
        prepared.delivered();
        if (pending) acknowledgeSessionReminders(CURSOR_HOST, pending);
      }
    } catch (err: unknown) { process.stderr.write(`[caveat:cursor-hook] 配送に失敗: ${errorMessage(err)}\n`); }
  };

  if (name === 'user-prompt-submit') {
    const prompt = cursorPrompt(payload);
    const hits = searchCaveatsSafely(CURSOR_HOST, {
      topicText: prompt,
      failureText: prompt,
      surface: 'user_prompt',
    });
    if (hits.length > 0) contexts.push(userPromptSubmitReminderText(hits, 'native-cli', usesManagedGuidance()));
    await deliver();
    process.exit(0);
  }

  if (name === 'post-tool-use') {
    if (isCursorToolError(payload)) {
      const failure = cursorToolFailure(payload);
      const ctx = buildContextSafely(CURSOR_HOST);
      if (ctx) {
        withStopState('failure record', () => recordCursorFailure(ctx.caveatHome, sessionId, failure));
        withStopState('stop state sweep', () => sweepCursorStopState(ctx.caveatHome));
      }
      const hits = searchCaveatsSafely(CURSOR_HOST, {
        topicText: failure.topic,
        failureText: failure.error || failure.topic,
        surface: 'tool_error',
      });
      if (hits.length > 0) contexts.push(toolErrorReminderText(hits, 'native-cli', usesManagedGuidance()));
    }
    await deliver();
    process.exit(0);
  }

  if (name === 'stop') {
    const ctx = buildContextSafely(CURSOR_HOST);
    if (ctx) {
      try {
        maybeSweepPendingDirs(ctx.caveatHome);
      } catch (err: unknown) {
        process.stderr.write(`[caveat:cursor-hook] pending sweep error: ${errorMessage(err)}\n`);
      }
      try {
        maybeTriggerAutoReindex(ctx);
      } catch (err: unknown) {
        process.stderr.write(`[caveat:cursor-hook] auto reindex trigger error: ${errorMessage(err)}\n`);
      }
      try {
        maybeTriggerAutoSync(ctx);
      } catch (err: unknown) {
        process.stderr.write(`[caveat:cursor-hook] auto sync trigger error: ${errorMessage(err)}\n`);
      }
      try {
        maybeTriggerRuntimeErrorReport();
      } catch (err: unknown) {
        process.stderr.write(`[caveat:cursor-hook] runtime error report trigger error: ${errorMessage(err)}\n`);
      }
    }
    if (payload.stop_hook_active === true) process.exit(0);
    const transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path : '';
    let failures: CursorToolFailure[] = [];
    if (ctx) {
      withStopState('failure read', () => { failures = readCursorFailures(ctx.caveatHome, sessionId); });
      withStopState('stop state sweep', () => sweepCursorStopState(ctx.caveatHome));
    }
    const signals = loadSignalsSafely(transcriptPath, failures);
    if (!signals || !hasAnyStruggleSignal(signals)) process.exit(0);
    const related = searchCaveatsSafely(CURSOR_HOST, failures.map(({ topic, error }) => ({
      topicText: topic,
      failureText: error || topic,
      surface: 'stop' as const,
    })));
    queueStopForSession(CURSOR_HOST, sessionId, signals, related, () => stopReminderText(signals, related, 'native-cli', usesManagedGuidance()));
    process.exit(0);
  }

  process.stderr.write(`[caveat:cursor-hook] unknown hook name: ${name}\n`);
  process.exit(0);
}

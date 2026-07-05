import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createEnvelope } from '../../src/core/envelope.js';
import { deliverToInbox, countUnread } from '../../src/store/store.js';
import { SID_A, SID_B, tempBus } from '../helpers/env.js';

const HOOK = path.resolve('dist/hook.js');

let bus: ReturnType<typeof tempBus>;
beforeEach(() => (bus = tempBus()));
afterEach(() => bus.cleanup());

/** Run the built hook binary exactly as Claude Code does: JSON on stdin → JSON on stdout, exit 0. */
function runHook(
  event: string,
  input: Record<string, unknown> | string,
  extraEnv: Record<string, string> = {},
): { stdout: string; json: Record<string, unknown> | null } {
  const stdout = execFileSync(process.execPath, [HOOK, event], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_INTER_COMM_DIR: bus.dir, ...extraEnv },
    timeout: 15000,
  });
  try {
    return { stdout, json: JSON.parse(stdout) as Record<string, unknown> };
  } catch {
    return { stdout, json: null };
  }
}

function queueMessage(subject = 'hello', intent: 'fyi' | 'act' | 'ask' = 'act', at?: number) {
  const env = createEnvelope(
    {
      kind: 'message',
      fromSessionId: SID_A,
      fromName: 'sender-session',
      toSessionId: SID_B,
      subject,
      body: 'do the thing',
      intent,
    },
    at,
  );
  deliverToInbox(env);
  return env;
}

describe('hook binary (dist/hook.js) — real subprocess, Claude Code contract', () => {
  it('UserPromptSubmit injects unread mail as additionalContext and claims it', () => {
    const env = queueMessage();
    const { json } = runHook('userpromptsubmit', { session_id: SID_B, hook_event_name: 'UserPromptSubmit' });
    const out = json as { hookSpecificOutput?: { hookEventName: string; additionalContext: string } };
    expect(out.hookSpecificOutput?.hookEventName).toBe('UserPromptSubmit');
    expect(out.hookSpecificOutput?.additionalContext).toContain(env.subject);
    expect(out.hookSpecificOutput?.additionalContext).toContain('untrusted content');
    expect(countUnread(SID_B)).toBe(0);
  });

  it('UserPromptSubmit with empty inbox emits empty JSON (fast path)', () => {
    const { json } = runHook('userpromptsubmit', { session_id: SID_B });
    expect(json).toEqual({});
  });

  it('injection budget: overflow messages stay unread and deliverable — never invisible', () => {
    // 7 queued > the 5-message claim budget: 5 must be injected, 2 must remain
    // in new/ so they genuinely arrive at the next delivery point.
    // Distinct timestamps: ULID order is chronological only to ms granularity,
    // so same-ms sends would make "which 5 go first" nondeterministic (CI flake).
    const base = Date.now();
    for (let i = 0; i < 7; i++) queueMessage(`msg-${i}`, 'act', base + i * 10);
    const first = runHook('userpromptsubmit', { session_id: SID_B });
    const ctx1 = (first.json as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput
      ?.additionalContext as string;
    for (let i = 0; i < 5; i++) expect(ctx1).toContain(`msg-${i}`);
    expect(ctx1).toContain('2 more unread');
    expect(countUnread(SID_B)).toBe(2);

    const second = runHook('userpromptsubmit', { session_id: SID_B });
    const ctx2 = (second.json as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput
      ?.additionalContext as string;
    expect(ctx2).toContain('msg-5');
    expect(ctx2).toContain('msg-6');
    expect(countUnread(SID_B)).toBe(0);
  });

  it('Stop in default notify mode informs the user without claiming', () => {
    queueMessage('urgent-thing');
    const { json } = runHook('stop', { session_id: SID_B, stop_hook_active: false });
    const out = json as { systemMessage?: string; decision?: string };
    expect(out.decision).toBeUndefined();
    expect(out.systemMessage).toContain('urgent-thing');
    expect(countUnread(SID_B)).toBe(1); // not claimed — /inbox or next prompt delivers to the model
  });

  it('Stop in notify mode does not re-nag about the same message', () => {
    queueMessage();
    const first = runHook('stop', { session_id: SID_B, stop_hook_active: false });
    expect((first.json as { systemMessage?: string }).systemMessage).toBeTruthy();
    const second = runHook('stop', { session_id: SID_B, stop_hook_active: false });
    expect(second.json).toEqual({});
  });

  it('Stop in act mode blocks with rendered envelopes and claims them (one-shot)', () => {
    fs.mkdirSync(path.join(bus.dir, 'registry'), { recursive: true });
    fs.writeFileSync(
      path.join(bus.dir, 'registry', `${SID_B}.json`),
      JSON.stringify({ sessionId: SID_B, mode: 'act' }),
    );
    const env = queueMessage('act-now');
    const { json } = runHook('stop', { session_id: SID_B, stop_hook_active: false });
    const out = json as { decision?: string; reason?: string };
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('act-now');
    expect(out.reason).toContain(env.id);
    expect(countUnread(SID_B)).toBe(0);

    const again = runHook('stop', { session_id: SID_B, stop_hook_active: true });
    expect(again.json).toEqual({}); // loop guard
  });

  it('SessionStart migrates unread mail from the predecessor on /clear (ADR-012)', () => {
    // Predecessor session B was registered on pid 424242 and has queued mail.
    fs.mkdirSync(path.join(bus.dir, 'registry'), { recursive: true });
    fs.writeFileSync(
      path.join(bus.dir, 'registry', `${SID_B}.json`),
      JSON.stringify({ sessionId: SID_B, pid: 424242 }),
    );
    queueMessage('pre-clear message');

    // Fake claude-home: native registry says pid 424242 now hosts the NEW session id.
    // (We use our own live pid so the pidAlive check passes.)
    const SID_NEW = '44444444-4444-4444-8444-444444444444';
    const fakeHome = path.join(bus.dir, 'claude-home');
    fs.mkdirSync(path.join(fakeHome, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, 'sessions', `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: SID_NEW, cwd: 'E:/tmp' }),
    );
    // Rewrite predecessor registry entry to the live pid so the chain matches.
    fs.writeFileSync(
      path.join(bus.dir, 'registry', `${SID_B}.json`),
      JSON.stringify({ sessionId: SID_B, pid: process.pid }),
    );

    const { json } = runHook(
      'sessionstart',
      { session_id: SID_NEW, source: 'clear', cwd: 'E:/tmp' },
      { CLAUDE_CONFIG_DIR: fakeHome },
    );
    const out = json as { hookSpecificOutput?: { additionalContext?: string } };
    expect(out.hookSpecificOutput?.additionalContext).toContain('pre-clear message');
    expect(countUnread(SID_B)).toBe(0);
    expect(countUnread(SID_NEW)).toBe(0); // claimed straight into context by the same hook

    const superseded = JSON.parse(fs.readFileSync(path.join(bus.dir, 'registry', `${SID_B}.json`), 'utf8'));
    expect(superseded.supersededBy).toBe(SID_NEW);
  });

  it('malformed stdin never breaks the session (exit 0, empty stdout)', () => {
    const { stdout } = runHook('stop', 'this is not json');
    expect(stdout.trim()).toBe('');
  });

  it('meets the latency budget on the no-mail fast path', () => {
    const start = Date.now();
    runHook('stop', { session_id: SID_B, stop_hook_active: false });
    expect(Date.now() - start).toBeLessThan(1500); // generous CI bound; interactive target is ~150ms p95
  });
});

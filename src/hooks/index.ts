/**
 * Hook entry: `node dist/hook.js <sessionstart|userpromptsubmit|stop|sessionend>`
 *
 * This file IS the delivery ladder (docs/ARCHITECTURE.md): Claude Code invokes
 * it at each natural boundary of a session, and it turns that boundary into a
 * mail-delivery point by claiming unread envelopes and emitting them as hook
 * output. Which event does what:
 *
 * - SessionStart  → register the session; migrate mail from a /clear
 *                   predecessor; inject anything queued while it was away.
 * - UserPromptSubmit → inject unread mail alongside whatever the user typed.
 * - Stop          → "notify" mode (default): show the human a 📨 notice and
 *                   leave the model undisturbed — the mail stays unread so the
 *                   next prompt/check_inbox delivers it. "act" mode (opt-in per
 *                   session, e.g. via standby): block the stop so the model
 *                   handles the message immediately. One-shot by construction:
 *                   Claude Code sets stop_hook_active on the continuation.
 * - SessionEnd    → registry hygiene.
 *
 * Hard contract: always exit 0, JSON on stdout only, errors become a single
 * stderr line. A broken mailbox must never break someone's session — and this
 * runs on every turn boundary, so the no-mail fast path must stay trivially
 * cheap (one readdir).
 */
import { renderEnvelope, Envelope } from '../core/envelope.js';
import { loadConfig } from '../core/config.js';
import { claimUnread, countUnread, migrateInbox, peekUnread } from '../store/store.js';
import { liveSessions, readRegistry, readRegistryEntry, upsertRegistry } from '../directory/directory.js';

interface HookInput {
  session_id: string;
  cwd?: string;
  hook_event_name?: string;
  source?: string; // SessionStart: startup | resume | clear | compact
  stop_hook_active?: boolean;
  [k: string]: unknown;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => resolve(data), 5000);
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function emit(json: unknown): void {
  process.stdout.write(JSON.stringify(json));
}

/** How many messages a single injection may claim (the rest stay unread in new/). */
function claimBudget(): number {
  return loadConfig().injectionBudget.maxMessages;
}

/**
 * Injection budget: every CLAIMED message is rendered (over the byte budget it
 * degrades to a one-line summary rather than disappearing — a claimed message
 * must never be invisible); messages beyond the claim budget stay in new/ and
 * arrive at the next delivery point.
 */
function renderBudgeted(envelopes: Envelope[], remainingUnread: number): string {
  const cfg = loadConfig();
  const maxBytes = cfg.injectionBudget.maxKB * 1024;
  const parts: string[] = [];
  let bytes = 0;
  for (const env of envelopes) {
    const rendered = renderEnvelope(env);
    const size = Buffer.byteLength(rendered, 'utf8');
    if (bytes + size > maxBytes && parts.length > 0) {
      const from = env.data.from.name ?? env.data.from.sessionId.slice(0, 8);
      parts.push(
        `📨 ${env.id} from "${from}" — ${env.subject.replace(/[\r\n]+/g, ' ')} ` +
          `(delivered but too large for this injection — read it with check_inbox unread_only:false)`,
      );
      continue;
    }
    parts.push(rendered);
    bytes += size;
  }
  if (remainingUnread > 0) {
    parts.push(
      `…plus ${remainingUnread} more unread message(s) — they arrive at the next delivery point, or read them now via the intercomm check_inbox tool.`,
    );
  }
  return parts.join('\n\n---\n\n');
}

function selfPid(sessionId: string): number | undefined {
  return liveSessions().find((s) => s.sessionId === sessionId)?.pid;
}

function handleSessionStart(input: HookInput): void {
  const sid = input.session_id;
  const pid = selfPid(sid);
  const live = liveSessions().find((s) => s.sessionId === sid);
  upsertRegistry({ sessionId: sid, ...(pid ? { pid } : {}), ...(live?.name ? { name: live.name } : {}), ...(input.cwd ? { cwd: input.cwd } : {}) });

  // Continuity (ADR-012): on /clear the process keeps its PID but mints a new sessionId.
  if (input.source === 'clear' && pid) {
    for (const entry of readRegistry()) {
      if (entry.pid === pid && entry.sessionId !== sid && !entry.supersededBy) {
        const moved = migrateInbox(entry.sessionId, sid);
        upsertRegistry({ sessionId: entry.sessionId, supersededBy: sid });
        if (moved > 0) console.error(`[intercomm] migrated ${moved} unread message(s) from predecessor session`);
      }
    }
  }

  const claimed = claimUnread(sid, claimBudget());
  if (claimed.envelopes.length === 0) return emit({});
  emit({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: `You have ${claimed.envelopes.length} inter-session message(s):\n\n${renderBudgeted(claimed.envelopes, claimed.remaining)}`,
    },
  });
}

function handleUserPromptSubmit(input: HookInput): void {
  const sid = input.session_id;
  if (countUnread(sid) === 0) return emit({});
  const claimed = claimUnread(sid, claimBudget());
  if (claimed.envelopes.length === 0) return emit({});
  emit({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: `Inter-session message(s) received:\n\n${renderBudgeted(claimed.envelopes, claimed.remaining)}`,
    },
  });
}

function handleStop(input: HookInput): void {
  const sid = input.session_id;
  if (input.stop_hook_active) return emit({}); // loop guard (verified: spike S3)
  const unreadCount = countUnread(sid);
  if (unreadCount === 0) return emit({});

  const entry = readRegistryEntry(sid);
  const mode = entry?.mode ?? loadConfig().stopHookMode;

  if (mode === 'act') {
    const claimed = claimUnread(sid, claimBudget());
    if (claimed.envelopes.length === 0) return emit({});
    emit({
      decision: 'block',
      reason:
        `New inter-session message(s) arrived — handle them now per their intent, then reply/ack via the intercomm tools:\n\n` +
        renderBudgeted(claimed.envelopes, claimed.remaining),
      systemMessage: `📨 intercomm: handling ${claimed.envelopes.length} new message(s) (act mode)`,
    });
    return;
  }

  // notify (default, ADR-013): tell the human, do NOT claim — /inbox or the next prompt delivers to the model.
  const newest = peekUnread(sid).at(-1);
  if (entry?.lastNotifiedMsgId && newest && entry.lastNotifiedMsgId >= newest.id) return emit({}); // don't re-nag
  if (newest) upsertRegistry({ sessionId: sid, lastNotifiedMsgId: newest.id });
  const from = newest?.data.from.name ?? newest?.data.from.sessionId.slice(0, 8) ?? 'another session';
  emit({
    systemMessage: `📨 intercomm: ${unreadCount} new inter-session message(s) — latest from "${from}": "${newest?.subject ?? ''}". Ask me to check the inter-comm inbox to read and act on them.`,
  });
}

function handleSessionEnd(input: HookInput): void {
  upsertRegistry({ sessionId: input.session_id, endedAt: new Date().toISOString() });
  emit({});
}

async function main(): Promise<void> {
  const event = (process.argv[2] ?? '').toLowerCase();
  let input: HookInput;
  try {
    input = JSON.parse(await readStdin()) as HookInput;
    if (!input.session_id) throw new Error('no session_id');
  } catch (err) {
    console.error(`[intercomm] hook ${event}: bad stdin (${(err as Error).message})`);
    return;
  }
  try {
    switch (event) {
      case 'sessionstart': return handleSessionStart(input);
      case 'userpromptsubmit': return handleUserPromptSubmit(input);
      case 'stop': return handleStop(input);
      case 'sessionend': return handleSessionEnd(input);
      default:
        console.error(`[intercomm] unknown hook event: ${event}`);
    }
  } catch (err) {
    console.error(`[intercomm] hook ${event} failed: ${(err as Error).message}`);
  }
}

await main();
process.exit(0);

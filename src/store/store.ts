/**
 * The message store — a maildir-pattern mailbox on the local filesystem.
 *
 * Why maildir (and not SQLite / a daemon / a socket bus):
 * - Multiple uncoordinated processes (every session's MCP server + every hook
 *   invocation) read and write concurrently. `rename()` within one volume is
 *   atomic on NTFS/APFS/ext4, so "which directory a file is in" becomes a
 *   race-free state machine: tmp/ → new/ (sent) → cur/ (delivered) → done/ (acked).
 * - Exactly-once delivery needs no locks: claiming = renaming new/→cur/.
 *   Whoever wins the rename owns the message; losers get ENOENT and move on.
 * - Files are debuggable (open the JSON), survive crashes, and need zero
 *   lifecycle management — there is nothing to start, stop, or corrupt.
 *
 * Invariants this module must preserve (see docs/ARCHITECTURE.md):
 * - Envelopes are immutable once written; state changes are directory moves.
 * - tmp/ lives INSIDE each inbox so renames never cross volumes (EXDEV).
 * - Nothing on the read/hook path ever throws for a malformed file — bad
 *   envelopes are quarantined so one corrupt message can't wedge an inbox.
 * - Flow control runs at write time so a runaway sender gets a structured
 *   error immediately instead of flooding a recipient.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Envelope, EnvelopeSchema, sessionIdFromUri } from '../core/envelope.js';
import { ulidTime, isUlid } from '../core/ulid.js';
import { loadConfig } from '../core/config.js';
import { auditLogPath, dataDir, inboxDirs, quarantineDir } from '../platform/paths.js';
import { renameSync, writeFileAtomicSync, unlinkSync } from '../platform/retry-fs.js';

export type MessageState = 'queued' | 'delivered' | 'acked' | 'expired' | 'unknown';

export interface AuditEvent {
  event: 'sent' | 'delivered' | 'acked' | 'expired' | 'rejected' | 'migrated';
  msgId: string;
  from?: string;
  to?: string;
  at: string;
  note?: string;
}

export class FlowControlError extends Error {
  constructor(
    message: string,
    public readonly code: 'INBOX_FULL' | 'RATE_LIMITED' | 'THREAD_TOO_DEEP' | 'BODY_TOO_LARGE',
  ) {
    super(message);
  }
}

function ensureInbox(sessionId: string) {
  // 0o700 on the data root: the same-OS-user trust boundary shouldn't leak
  // mail to other local users on systems with permissive home dirs (no-op on Windows).
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const dirs = inboxDirs(sessionId);
  for (const d of [dirs.tmp, dirs.new, dirs.cur, dirs.done]) fs.mkdirSync(d, { recursive: true });
  return dirs;
}

export function audit(entry: AuditEvent): void {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.appendFileSync(auditLogPath(), JSON.stringify(entry) + '\n');
  } catch {
    // Audit failures never break the message path.
  }
}

function listEnvelopes(dir: string): Envelope[] {
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Envelope[] = [];
  for (const f of files.sort()) {
    const full = path.join(dir, f);
    try {
      const parsed = EnvelopeSchema.parse(JSON.parse(fs.readFileSync(full, 'utf8')));
      out.push(parsed);
    } catch {
      quarantine(full);
    }
  }
  return out;
}

function quarantine(file: string): void {
  try {
    fs.mkdirSync(quarantineDir(), { recursive: true });
    renameSync(file, path.join(quarantineDir(), `${Date.now()}-${path.basename(file)}`));
  } catch {
    /* never throw from the read path */
  }
}

/** Flow control per DESIGN §5.4.1 — enforced at write time, structured errors to the sender. */
function checkFlowControl(env: Envelope): void {
  const cfg = loadConfig();
  const toSid = sessionIdFromUri(env.to);
  const dirs = inboxDirs(toSid);

  if (Buffer.byteLength(env.data.body, 'utf8') > cfg.maxBodyKB * 1024) {
    throw new FlowControlError(
      `Message body exceeds ${cfg.maxBodyKB} KB — put large content in a file and attach its path instead.`,
      'BODY_TOO_LARGE',
    );
  }
  if (env.threaddepth > cfg.maxThreadDepth) {
    throw new FlowControlError(
      `Thread depth ${env.threaddepth} exceeds the loop-breaker limit (${cfg.maxThreadDepth}). A human must continue this thread.`,
      'THREAD_TOO_DEEP',
    );
  }

  let unread: string[] = [];
  try {
    unread = fs.readdirSync(dirs.new).filter((f) => f.endsWith('.json'));
  } catch {
    return; // no inbox yet — nothing to limit
  }
  if (unread.length >= cfg.maxUnreadPerInbox) {
    throw new FlowControlError(
      `Recipient inbox is full (${unread.length} unread, cap ${cfg.maxUnreadPerInbox}). Wait for the recipient to read mail.`,
      'INBOX_FULL',
    );
  }

  // Rate limit: recent messages from this sender in new/ + cur/ (ULID encodes send time).
  const windowStart = Date.now() - cfg.rateLimit.perMinutes * 60_000;
  let recent = 0;
  for (const dir of [dirs.new, dirs.cur]) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }
    for (const f of files) {
      const id = f.replace(/\.json$/, '');
      if (!isUlid(id) || ulidTime(id) < windowStart) continue;
      try {
        const e = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Envelope;
        if (e.source === env.source) recent++;
      } catch {
        /* ignore */
      }
    }
  }
  if (recent >= cfg.rateLimit.messages) {
    throw new FlowControlError(
      `Rate limit: ${recent} messages to this recipient in the last ${cfg.rateLimit.perMinutes} min (cap ${cfg.rateLimit.messages}).`,
      'RATE_LIMITED',
    );
  }
}

/** Durable, atomic send: flow control → tmp → rename into new/ (maildir publish). */
export function deliverToInbox(env: Envelope): void {
  checkFlowControl(env);
  const toSid = sessionIdFromUri(env.to);
  const dirs = ensureInbox(toSid);
  writeFileAtomicSync(path.join(dirs.new, `${env.id}.json`), JSON.stringify(env, null, 2), dirs.tmp);
  audit({ event: 'sent', msgId: env.id, from: env.source, to: env.to, at: new Date().toISOString() });
}

export interface ClaimResult {
  envelopes: Envelope[];
  remaining: number;
}

/**
 * Exactly-once claim: atomic rename new/ → cur/. Rename losers skip (another
 * handler won). Ordering by ULID = chronological.
 */
export function claimUnread(sessionId: string, limit = Infinity): ClaimResult {
  const dirs = ensureInbox(sessionId);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dirs.new).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return { envelopes: [], remaining: 0 };
  }
  const claimed: Envelope[] = [];
  let index = 0;
  for (const f of files) {
    if (claimed.length >= limit) break;
    index++;
    const from = path.join(dirs.new, f);
    const to = path.join(dirs.cur, f);
    try {
      renameSync(from, to);
    } catch {
      continue; // raced — someone else claimed it
    }
    try {
      const env = EnvelopeSchema.parse(JSON.parse(fs.readFileSync(to, 'utf8')));
      claimed.push(env);
      audit({ event: 'delivered', msgId: env.id, to: env.to, at: new Date().toISOString() });
    } catch {
      quarantine(to);
    }
  }
  return { envelopes: claimed, remaining: Math.max(0, files.length - index) };
}

export function countUnread(sessionId: string): number {
  try {
    return fs.readdirSync(inboxDirs(sessionId).new).filter((f) => f.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

export function peekUnread(sessionId: string): Envelope[] {
  return listEnvelopes(inboxDirs(sessionId).new);
}

export function listInbox(sessionId: string, unreadOnly: boolean): { unread: Envelope[]; read: Envelope[] } {
  const dirs = inboxDirs(sessionId);
  return {
    unread: listEnvelopes(dirs.new),
    read: unreadOnly ? [] : listEnvelopes(dirs.cur),
  };
}

/** Find a message by id in any state dir of an inbox. */
function locate(sessionId: string, msgId: string): { file: string; state: MessageState } | null {
  const dirs = inboxDirs(sessionId);
  const candidates: Array<[string, MessageState]> = [
    [dirs.new, 'queued'],
    [dirs.cur, 'delivered'],
    [dirs.done, 'acked'],
  ];
  for (const [dir, state] of candidates) {
    const file = path.join(dir, `${msgId}.json`);
    if (fs.existsSync(file)) return { file, state };
  }
  return null;
}

export function readMessage(sessionId: string, msgId: string): Envelope | null {
  if (!isUlid(msgId)) return null; // ULID-validated before path use (path-traversal guard)
  const loc = locate(sessionId, msgId);
  if (!loc) return null;
  try {
    return EnvelopeSchema.parse(JSON.parse(fs.readFileSync(loc.file, 'utf8')));
  } catch {
    return null;
  }
}

export function ackMessage(sessionId: string, msgId: string): Envelope | null {
  if (!isUlid(msgId)) return null;
  const dirs = ensureInbox(sessionId);
  const loc = locate(sessionId, msgId);
  if (!loc || loc.state === 'acked') return null;
  const env = readMessage(sessionId, msgId);
  if (!env) return null;
  try {
    renameSync(loc.file, path.join(dirs.done, `${msgId}.json`));
  } catch {
    return null;
  }
  audit({ event: 'acked', msgId, to: env.to, at: new Date().toISOString() });
  return env;
}

/** Sender-side visibility (DESIGN §5.3): resolve state via audit log + inbox location. */
export function getMessageStatus(msgId: string): { state: MessageState; to?: string; timestamps: Record<string, string> } {
  if (!isUlid(msgId)) return { state: 'unknown', timestamps: {} };
  const timestamps: Record<string, string> = {};
  let to: string | undefined;
  try {
    const lines = fs.readFileSync(auditLogPath(), 'utf8').split('\n');
    for (const line of lines) {
      if (!line.includes(msgId)) continue;
      try {
        const e = JSON.parse(line) as AuditEvent;
        if (e.msgId === msgId) {
          timestamps[e.event] = e.at;
          if (e.to) to = e.to;
        }
      } catch {
        /* skip */
      }
    }
  } catch {
    /* no audit yet */
  }
  if (!to) return { state: 'unknown', timestamps };
  const loc = locate(sessionIdFromUri(to), msgId);
  const state: MessageState = loc?.state ?? (timestamps['expired'] ? 'expired' : timestamps['acked'] ? 'acked' : 'unknown');
  return { state, to, timestamps };
}

/** Session-ID continuity (ADR-012): move unread mail from a predecessor inbox. */
export function migrateInbox(fromSessionId: string, toSessionId: string): number {
  const from = inboxDirs(fromSessionId);
  const to = ensureInbox(toSessionId);
  let moved = 0;
  let files: string[] = [];
  try {
    files = fs.readdirSync(from.new).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  for (const f of files) {
    try {
      renameSync(path.join(from.new, f), path.join(to.new, f));
      moved++;
      audit({ event: 'migrated', msgId: f.replace(/\.json$/, ''), from: fromSessionId, to: toSessionId, at: new Date().toISOString() });
    } catch {
      /* raced or gone */
    }
  }
  return moved;
}

/**
 * TTL janitor: unlink messages older than retentionDays from every state dir
 * (new/, cur/, done/), using the timestamp encoded in each ULID filename.
 * Empty inbox directory trees are left in place — they are a few inodes and
 * removing them would race concurrent writers.
 */
export function gc(now = Date.now()): number {
  const cfg = loadConfig();
  const cutoff = now - cfg.retentionDays * 86_400_000;
  const root = path.join(dataDir(), 'messages');
  let removed = 0;
  let sids: string[] = [];
  try {
    sids = fs.readdirSync(root);
  } catch {
    return 0;
  }
  for (const sid of sids) {
    const dirs = inboxDirs(sid);
    for (const dir of [dirs.done, dirs.cur, dirs.new]) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      } catch {
        continue;
      }
      for (const f of files) {
        const id = f.replace(/\.json$/, '');
        if (isUlid(id) && ulidTime(id) < cutoff) {
          try {
            unlinkSync(path.join(dir, f));
            removed++;
            audit({ event: 'expired', msgId: id, at: new Date(now).toISOString() });
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
  return removed;
}

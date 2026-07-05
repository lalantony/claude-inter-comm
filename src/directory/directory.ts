/**
 * Session discovery and target resolution.
 *
 * Two sources, merged:
 * 1. Claude Code's own live-session registry (~/.claude/sessions/<pid>.json) —
 *    authoritative for what is running right now, including user-assigned
 *    names and idle/working status. It's an undocumented format, so parsing
 *    is deliberately tolerant (passthrough schema, skip-don't-fail) and
 *    every entry is validated against a live PID before we trust it.
 * 2. Our enrichment registry (~/.claude/inter-comm/registry/) — written by the
 *    SessionStart hook. It remembers recently-ended sessions (so you can
 *    queue mail to them), self-declared roles, delivery mode (notify/act),
 *    and the pid→sessionId chain used for /clear continuity migration.
 *
 * Resolution philosophy (docs/ARCHITECTURE.md): resolve at SEND time, never
 * cache — so /rename is picked up instantly. Never fuzzy-deliver: an
 * ambiguous name returns candidates for the model to disambiguate with the
 * user. Exact session IDs always deliver even when unknown, because replies
 * must reach senders that exited after sending.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canonicalName, namesMatch } from '../platform/canonical.js';
import { nativeSessionsDir, registryDir } from '../platform/paths.js';
import { pidAlive } from '../platform/proc.js';
import { writeFileAtomicSync } from '../platform/retry-fs.js';

/** Version-tolerant adapter over Claude Code's native live-session registry (ADR-004). */
const NativeSessionSchema = z
  .object({
    pid: z.number().int(),
    sessionId: z.string().uuid(),
    cwd: z.string(),
    startedAt: z.number().optional(),
    version: z.string().optional(),
    kind: z.string().optional(),
    entrypoint: z.string().optional(),
    name: z.string().optional(),
    status: z.string().optional(),
  })
  .passthrough();

export interface SessionInfo {
  sessionId: string;
  name?: string | undefined;
  cwd: string;
  pid?: number | undefined;
  status: 'idle' | 'working' | 'offline' | 'unknown';
  live: boolean;
  role?: string | undefined;
  description?: string | undefined;
  lastSeenAt?: string | undefined;
}

const RegistryEntrySchema = z
  .object({
    sessionId: z.string().uuid(),
    pid: z.number().int().optional(),
    name: z.string().optional(),
    cwd: z.string().optional(),
    role: z.string().optional(),
    description: z.string().optional(),
    mode: z.enum(['notify', 'act']).optional(),
    lastSeenAt: z.string().optional(),
    endedAt: z.string().optional(),
    supersededBy: z.string().optional(),
    lastNotifiedMsgId: z.string().optional(),
  })
  .passthrough();

export type RegistryEntry = z.infer<typeof RegistryEntrySchema>;

export function liveSessions(): SessionInfo[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(nativeSessionsDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: SessionInfo[] = [];
  for (const f of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(nativeSessionsDir(), f), 'utf8'));
      const s = NativeSessionSchema.parse(raw);
      if (!pidAlive(s.pid)) continue;
      out.push({
        sessionId: s.sessionId,
        name: s.name,
        cwd: s.cwd,
        pid: s.pid,
        status: s.status === 'idle' ? 'idle' : s.status ? 'working' : 'unknown',
        live: true,
      });
    } catch {
      /* skip malformed/foreign entries — never fail discovery */
    }
  }
  return out;
}

export function readRegistry(): RegistryEntry[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(registryDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: RegistryEntry[] = [];
  for (const f of files) {
    try {
      out.push(RegistryEntrySchema.parse(JSON.parse(fs.readFileSync(path.join(registryDir(), f), 'utf8'))));
    } catch {
      /* skip */
    }
  }
  return out;
}

export function readRegistryEntry(sessionId: string): RegistryEntry | null {
  try {
    return RegistryEntrySchema.parse(
      JSON.parse(fs.readFileSync(path.join(registryDir(), `${sessionId}.json`), 'utf8')),
    );
  } catch {
    return null;
  }
}

export function upsertRegistry(entry: Partial<RegistryEntry> & { sessionId: string }): RegistryEntry {
  fs.mkdirSync(registryDir(), { recursive: true });
  const existing = readRegistryEntry(entry.sessionId) ?? { sessionId: entry.sessionId };
  // Validate before persisting, and write atomically (tmp+rename with the
  // Windows retry) — hook and MCP-server processes upsert concurrently, and a
  // torn registry file would silently drop fields like supersededBy.
  const merged = RegistryEntrySchema.parse({ ...existing, ...entry, lastSeenAt: new Date().toISOString() });
  writeFileAtomicSync(path.join(registryDir(), `${entry.sessionId}.json`), JSON.stringify(merged, null, 2), registryDir());
  return merged;
}

/** Live + recently-seen sessions, live wins on conflict; caller excluded. */
export function listSessions(callerSessionId?: string): SessionInfo[] {
  const live = liveSessions();
  const liveIds = new Set(live.map((s) => s.sessionId));
  const registry = readRegistry();
  const enrichment = new Map(registry.map((r) => [r.sessionId, r]));

  const merged: SessionInfo[] = live.map((s) => {
    const r = enrichment.get(s.sessionId);
    return { ...s, role: r?.role, description: r?.description, lastSeenAt: r?.lastSeenAt };
  });

  for (const r of registry) {
    if (liveIds.has(r.sessionId) || r.supersededBy) continue;
    merged.push({
      sessionId: r.sessionId,
      name: r.name,
      cwd: r.cwd ?? '',
      status: 'offline',
      live: false,
      role: r.role,
      description: r.description,
      lastSeenAt: r.lastSeenAt,
    });
  }

  return merged
    .filter((s) => s.sessionId !== callerSessionId)
    .sort((a, b) => Number(b.live) - Number(a.live) || (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
}

export interface ResolveOk {
  ok: true;
  session: SessionInfo;
}
export interface ResolveErr {
  ok: false;
  reason: 'ambiguous' | 'not_found';
  candidates: SessionInfo[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolution order (DESIGN §5.3.1): sessionId/URI → live name → registry name →
 * cwd/path suffix. Always resolved at send time; never fuzzy-deliver.
 */
export function resolveTarget(to: string, callerSessionId?: string): ResolveOk | ResolveErr {
  const sessions = listSessions(callerSessionId);
  const raw = to.startsWith('claude-code://session/') ? to.slice('claude-code://session/'.length) : to;

  if (UUID_RE.test(raw)) {
    const hit = sessions.find((s) => s.sessionId.toLowerCase() === raw.toLowerCase());
    if (hit) return { ok: true, session: hit };
    // Exact session IDs always deliver (queued): replies must reach senders that
    // have since exited or were never registered; stale queues are GC'd by retention.
    return {
      ok: true,
      session: { sessionId: raw.toLowerCase(), cwd: '', status: 'offline', live: false },
    };
  }

  const byName = sessions.filter((s) => s.name && namesMatch(s.name, raw));
  const liveByName = byName.filter((s) => s.live);
  const namePool = liveByName.length > 0 ? liveByName : byName;
  if (namePool.length === 1) return { ok: true, session: namePool[0] as SessionInfo };
  if (namePool.length > 1) return { ok: false, reason: 'ambiguous', candidates: namePool };

  const canonRaw = canonicalName(raw);
  const byCwd = sessions.filter((s) => {
    if (!s.cwd) return false;
    const norm = s.cwd.replace(/\\/g, '/').toLowerCase();
    const target = raw.replace(/\\/g, '/').toLowerCase();
    return norm === target || norm.endsWith('/' + target) || canonicalName(path.basename(norm)) === canonRaw;
  });
  const liveByCwd = byCwd.filter((s) => s.live);
  const cwdPool = liveByCwd.length > 0 ? liveByCwd : byCwd;
  if (cwdPool.length === 1) return { ok: true, session: cwdPool[0] as SessionInfo };
  if (cwdPool.length > 1) return { ok: false, reason: 'ambiguous', candidates: cwdPool };

  return { ok: false, reason: 'not_found', candidates: sessions.slice(0, 5) };
}

import os from 'node:os';
import path from 'node:path';

/** Root of the shared bus state. Stable across install channels (DESIGN ADR-011, IMPLEMENTATION §3.2). */
export function dataDir(): string {
  const override = process.env['CLAUDE_INTER_COMM_DIR'];
  if (override && override.trim()) return path.resolve(override);
  return path.join(os.homedir(), '.claude', 'inter-comm');
}

export function claudeHome(): string {
  return process.env['CLAUDE_CONFIG_DIR'] ?? path.join(os.homedir(), '.claude');
}

/** Claude Code's native live-session registry (read-only for us). */
export function nativeSessionsDir(): string {
  return path.join(claudeHome(), 'sessions');
}

export function messagesDir(sessionId: string): string {
  return path.join(dataDir(), 'messages', sessionId);
}

export function inboxDirs(sessionId: string) {
  const base = messagesDir(sessionId);
  return {
    base,
    tmp: path.join(base, 'tmp'),
    new: path.join(base, 'new'),
    cur: path.join(base, 'cur'),
    done: path.join(base, 'done'),
  };
}

export function registryDir(): string {
  return path.join(dataDir(), 'registry');
}

export function blobsDir(): string {
  return path.join(dataDir(), 'blobs');
}

export function auditLogPath(): string {
  return path.join(dataDir(), 'bus.jsonl');
}

export function configPath(): string {
  return path.join(dataDir(), 'config.json');
}

export function quarantineDir(): string {
  return path.join(dataDir(), 'quarantine');
}

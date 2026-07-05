/**
 * User configuration (~/.claude/inter-comm/config.json), zod-validated with
 * defaults applied field-by-field — a missing or partially-invalid file never
 * blocks the bus. Every limit here is a product decision documented in
 * docs/ARCHITECTURE.md (flow control, injection budget, delivery policy).
 */
import fs from 'node:fs';
import { z } from 'zod';
import { configPath } from '../platform/paths.js';

export const ConfigSchema = z.object({
  v: z.number().int().default(1),

  // Reserved for planned features (docs/BACKLOG.md) so users' configs stay
  // forward-compatible; not consumed anywhere yet.
  toastNotifications: z.boolean().default(true),
  allowWake: z.enum(['never', 'ask', 'auto']).default('ask'),
  wakeAllowedTools: z
    .array(z.string())
    .default(['Read', 'Grep', 'Glob', 'mcp__intercomm__reply', 'mcp__intercomm__ack', 'mcp__intercomm__check_inbox']),

  // Active settings.
  stopHookMode: z.enum(['notify', 'act']).default('notify'),
  rateLimit: z
    .object({ messages: z.number().int().positive(), perMinutes: z.number().positive() })
    .default({ messages: 20, perMinutes: 5 }),
  maxUnreadPerInbox: z.number().int().positive().default(50),
  maxThreadDepth: z.number().int().positive().default(10),
  injectionBudget: z
    .object({ maxMessages: z.number().int().positive(), maxKB: z.number().positive() })
    .default({ maxMessages: 5, maxKB: 8 }),
  retentionDays: z.number().positive().default(14),
  maxBodyKB: z.number().positive().default(64),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    cached = ConfigSchema.parse(raw);
  } catch {
    cached = ConfigSchema.parse({});
  }
  return cached;
}

export function resetConfigCache(): void {
  cached = null;
}

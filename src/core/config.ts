/**
 * User configuration (~/.claude/inter-comm/config.json). A missing or invalid
 * file never blocks the bus: valid fields are salvaged individually, invalid
 * ones fall back to defaults with a stderr warning. Every limit here is a
 * product decision documented in docs/ARCHITECTURE.md (flow control,
 * injection budget, delivery policy).
 */
import fs from 'node:fs';
import { z } from 'zod';
import { configPath } from '../platform/paths.js';

export const ConfigSchema = z.object({
  v: z.number().int().default(1),

  // Reserved for the planned wake feature (docs/BACKLOG.md) so users' configs
  // stay forward-compatible; not consumed anywhere yet. Intercomm tool names
  // are added to wakeAllowedTools at wake time (they differ per install channel).
  allowWake: z.enum(['never', 'ask', 'auto']).default('ask'),
  wakeAllowedTools: z.array(z.string()).default(['Read', 'Grep', 'Glob']),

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
  const defaults = ConfigSchema.parse({});
  let raw: Record<string, unknown> | null = null;
  try {
    raw = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Record<string, unknown>;
  } catch {
    cached = defaults; // no config file — defaults
    return cached;
  }
  const whole = ConfigSchema.safeParse(raw);
  if (whole.success) {
    cached = whole.data;
    return cached;
  }
  // Salvage field-by-field so one bad key doesn't silently reset the rest.
  const salvaged: Record<string, unknown> = { ...defaults };
  for (const [key, fieldSchema] of Object.entries(ConfigSchema.shape)) {
    if (!(key in raw)) continue;
    const res = (fieldSchema as z.ZodTypeAny).safeParse(raw[key]);
    if (res.success) salvaged[key] = res.data;
    else console.error(`[intercomm] config: ignoring invalid "${key}" (using default)`);
  }
  cached = ConfigSchema.parse(salvaged);
  return cached;
}

export function resetConfigCache(): void {
  cached = null;
}

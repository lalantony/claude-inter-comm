/**
 * Minimal ULID implementation (in-house to keep the zero-dependency rule).
 * ULIDs give us three properties the store leans on: uniqueness without
 * coordination between processes, lexicographic ordering that is chronological
 * to millisecond granularity (same-millisecond ids order randomly — fine for
 * inbox claim order), and a timestamp embedded in the id itself — which is
 * how rate-limit windows and retention GC work without any extra metadata.
 */
import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
export const ULID_REGEX = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function encodeTime(ms: number): string {
  let out = '';
  for (let i = 9; i >= 0; i--) {
    out = ENCODING[ms % 32] + out;
    ms = Math.floor(ms / 32);
  }
  return out;
}

function encodeRandom(): string {
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += ENCODING[(bytes[i] as number) % 32];
  }
  return out;
}

export function ulid(now = Date.now()): string {
  return encodeTime(now) + encodeRandom();
}

/** Extract the millisecond timestamp encoded in a ULID. */
export function ulidTime(id: string): number {
  let ms = 0;
  for (let i = 0; i < 10; i++) {
    ms = ms * 32 + ENCODING.indexOf(id[i] as string);
  }
  return ms;
}

export function isUlid(id: unknown): id is string {
  return typeof id === 'string' && ULID_REGEX.test(id);
}

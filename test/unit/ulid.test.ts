import { describe, expect, it } from 'vitest';
import { isUlid, ulid, ulidTime } from '../../src/core/ulid.js';

describe('ulid', () => {
  it('generates valid, unique ids', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const id = ulid();
      expect(isUlid(id)).toBe(true);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
  });

  it('round-trips the timestamp', () => {
    const now = Date.now();
    expect(ulidTime(ulid(now))).toBe(now);
  });

  it('sorts chronologically', () => {
    const a = ulid(1000);
    const b = ulid(2000);
    expect(a < b).toBe(true);
  });

  it('rejects path-traversal-shaped ids', () => {
    expect(isUlid('../../../etc/passwd')).toBe(false);
    expect(isUlid('..\\..\\evil')).toBe(false);
    expect(isUlid('')).toBe(false);
  });
});

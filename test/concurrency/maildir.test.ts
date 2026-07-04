import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fork } from 'node:child_process';
import path from 'node:path';
import { claimUnread } from '../../src/store/store.js';
import { SID_B, tempBus } from '../helpers/env.js';

let bus: ReturnType<typeof tempBus>;
beforeEach(() => (bus = tempBus()));
afterEach(() => bus.cleanup());

const WRITER = path.resolve('test/concurrency/writer.mjs');
const WRITERS = 4;
const PER_WRITER = 40;

describe('cross-process maildir concurrency (real child processes)', () => {
  it('no message lost, duplicated, or torn under concurrent writers racing a claimer', async () => {
    const writers = Array.from({ length: WRITERS }, (_, i) =>
      new Promise<number>((resolve) => {
        const child = fork(WRITER, [bus.dir, String(i), String(PER_WRITER), SID_B], { stdio: 'ignore' });
        child.on('exit', (code) => resolve(code ?? 1));
      }),
    );

    // Claim concurrently while writers are still writing (the production race).
    const seen = new Map<string, number>();
    const claimLoop = (async () => {
      const deadline = Date.now() + 25000;
      while (seen.size < WRITERS * PER_WRITER && Date.now() < deadline) {
        for (const env of claimUnread(SID_B).envelopes) {
          seen.set(env.id, (seen.get(env.id) ?? 0) + 1);
          expect(env.data.body.length).toBeGreaterThan(1024); // torn read would fail schema parse before this
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    })();

    const codes = await Promise.all(writers);
    await claimLoop;

    expect(codes).toEqual([0, 0, 0, 0]);
    expect(seen.size).toBe(WRITERS * PER_WRITER); // none lost
    for (const [, count] of seen) expect(count).toBe(1); // none duplicated
  }, 40000);
});

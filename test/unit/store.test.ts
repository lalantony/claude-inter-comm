import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEnvelope } from '../../src/core/envelope.js';
import {
  ackMessage,
  claimUnread,
  countUnread,
  deliverToInbox,
  FlowControlError,
  gc,
  getMessageStatus,
  migrateInbox,
} from '../../src/store/store.js';
import { SID_A, SID_B, tempBus } from '../helpers/env.js';

let bus: ReturnType<typeof tempBus>;
beforeEach(() => (bus = tempBus()));
afterEach(() => bus.cleanup());

function makeEnv(over: Partial<Parameters<typeof createEnvelope>[0]> = {}, now?: number) {
  return createEnvelope(
    {
      kind: 'message',
      fromSessionId: SID_A,
      toSessionId: SID_B,
      subject: 's',
      body: 'b',
      intent: 'fyi',
      ...over,
    },
    now,
  );
}

describe('maildir store', () => {
  it('send → claim → ack lifecycle with exactly-once claim', () => {
    const env = makeEnv();
    deliverToInbox(env);
    expect(countUnread(SID_B)).toBe(1);
    expect(getMessageStatus(env.id).state).toBe('queued');

    const first = claimUnread(SID_B);
    expect(first.envelopes.map((e) => e.id)).toEqual([env.id]);
    expect(claimUnread(SID_B).envelopes).toHaveLength(0); // second claim sees nothing
    expect(getMessageStatus(env.id).state).toBe('delivered');

    expect(ackMessage(SID_B, env.id)?.id).toBe(env.id);
    expect(ackMessage(SID_B, env.id)).toBeNull(); // double-ack is a no-op
    expect(getMessageStatus(env.id).state).toBe('acked');
  });

  it('claims in chronological (ULID) order', () => {
    const t = Date.now();
    const late = makeEnv({}, t + 5000);
    const early = makeEnv({}, t);
    deliverToInbox(late);
    deliverToInbox(early);
    const claimed = claimUnread(SID_B);
    expect(claimed.envelopes.map((e) => e.id)).toEqual([early.id, late.id]);
  });

  it('enforces the unread cap', () => {
    for (let i = 0; i < 50; i++) deliverToInbox(makeEnv({}, Date.now() - 10 * 60_000 - i * 1000)); // old → skip rate limit
    expect(() => deliverToInbox(makeEnv())).toThrow(FlowControlError);
    try {
      deliverToInbox(makeEnv());
    } catch (e) {
      expect((e as FlowControlError).code).toBe('INBOX_FULL');
    }
  });

  it('enforces the per-sender rate limit', () => {
    for (let i = 0; i < 20; i++) deliverToInbox(makeEnv());
    expect(() => deliverToInbox(makeEnv())).toThrow(/RATE|Rate/);
  });

  it('enforces thread depth (agent-loop breaker)', () => {
    expect(() => deliverToInbox(makeEnv({ threaddepth: 11 }))).toThrow(/loop-breaker|depth/);
  });

  it('enforces body size cap', () => {
    expect(() => deliverToInbox(makeEnv({ body: 'x'.repeat(65 * 1024) }))).toThrow(/KB/);
  });

  it('migrates unread mail to a successor session (ADR-012)', () => {
    deliverToInbox(makeEnv());
    deliverToInbox(makeEnv({}, Date.now() + 1));
    const SID_NEW = '33333333-3333-4333-8333-333333333333';
    expect(migrateInbox(SID_B, SID_NEW)).toBe(2);
    expect(countUnread(SID_B)).toBe(0);
    expect(countUnread(SID_NEW)).toBe(2);
  });

  it('gc expires old messages, keeps fresh ones', () => {
    const old = makeEnv({}, Date.now() - 20 * 86_400_000);
    const fresh = makeEnv({}, Date.now() - 1 * 86_400_000);
    deliverToInbox(old);
    deliverToInbox(fresh);
    const removed = gc();
    expect(removed).toBe(1);
    expect(countUnread(SID_B)).toBe(1);
  });
});

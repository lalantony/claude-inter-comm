import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createIntercommServer } from '../../src/server/server.js';
import { deliverToInbox } from '../../src/store/store.js';
import { createEnvelope } from '../../src/core/envelope.js';
import { SID_A, SID_B, tempBus } from '../helpers/env.js';

let bus: ReturnType<typeof tempBus>;
beforeEach(() => (bus = tempBus()));
afterEach(() => bus.cleanup());

async function connectedClient(sessionId: string) {
  const server = createIntercommServer(sessionId);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: unknown) {
  const c = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(c[0]!.text) as Record<string, unknown>;
}

describe('intercomm MCP server (in-memory transport)', () => {
  it('exposes the full tool surface', async () => {
    const client = await connectedClient(SID_A);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      [
        'ack',
        'check_inbox',
        'get_message_status',
        'list_sessions',
        'register_session',
        'reply',
        'send_message',
        'wait_for_message',
      ].sort(),
    );
  });

  it('send_message resolves by sessionId and reports delivery; recipient reads it via check_inbox', async () => {
    const sender = await connectedClient(SID_A);
    // Register B in the enrichment registry so it resolves even though not live.
    const receiver = await connectedClient(SID_B);
    await receiver.callTool({ name: 'register_session', arguments: { role: 'tester' } });

    const sendRes = await sender.callTool({
      name: 'send_message',
      arguments: { to: SID_B, subject: 'Run tests', body: 'Please run tests.', intent: 'act', expectsReply: true },
    });
    expect(sendRes.isError ?? false).toBe(false);
    const sent = textOf(sendRes);
    expect(sent['sent']).toBe(true);
    const messageId = sent['messageId'] as string;

    const inboxRes = await receiver.callTool({ name: 'check_inbox', arguments: {} });
    const inbox = textOf(inboxRes) as { newMessages: Array<{ id: string; subject: string; intent: string }> };
    expect(inbox.newMessages).toHaveLength(1);
    expect(inbox.newMessages[0]!.id).toBe(messageId);
    expect(inbox.newMessages[0]!.intent).toBe('act');

    // Sender sees delivered state.
    const statusRes = await sender.callTool({ name: 'get_message_status', arguments: { msgId: messageId } });
    expect((textOf(statusRes) as { state: string }).state).toBe('delivered');

    // Reply flows back.
    const replyRes = await receiver.callTool({
      name: 'reply',
      arguments: { replyTo: messageId, body: 'All green.' },
    });
    expect(replyRes.isError ?? false).toBe(false);
    const senderInbox = textOf(await sender.callTool({ name: 'check_inbox', arguments: {} })) as {
      newMessages: Array<{ replyTo: string; body: string }>;
    };
    expect(senderInbox.newMessages).toHaveLength(1);
    expect(senderInbox.newMessages[0]!.replyTo).toBe(messageId);
    expect(senderInbox.newMessages[0]!.body).toBe('All green.');
  });

  it('send_message returns structured candidates on unknown target', async () => {
    const sender = await connectedClient(SID_A);
    const res = await sender.callTool({ name: 'send_message', arguments: { to: 'no-such-session', subject: 's', body: 'b' } });
    expect(res.isError).toBe(true);
    const err = textOf(res);
    expect(err['error']).toMatch(/No session matches/);
    expect(Array.isArray(err['candidates'])).toBe(true);
  });

  it('wait_for_message returns queued mail immediately and switches to act mode', async () => {
    deliverToInbox(
      createEnvelope({ kind: 'message', fromSessionId: SID_A, toSessionId: SID_B, subject: 'go', body: 'do it', intent: 'act' }),
    );
    const receiver = await connectedClient(SID_B);
    const res = textOf(await receiver.callTool({ name: 'wait_for_message', arguments: { timeout_s: 5 } })) as {
      messages: Array<{ subject: string }>;
    };
    expect(res.messages).toHaveLength(1);
    expect(res.messages[0]!.subject).toBe('go');
  });

  it('wait_for_message wakes on late arrival (fs.watch/poll path)', async () => {
    const receiver = await connectedClient(SID_B);
    const waiting = receiver.callTool({ name: 'wait_for_message', arguments: { timeout_s: 15 } });
    setTimeout(() => {
      deliverToInbox(
        createEnvelope({ kind: 'message', fromSessionId: SID_A, toSessionId: SID_B, subject: 'late', body: 'x', intent: 'fyi' }),
      );
    }, 300);
    const res = textOf(await waiting) as { messages: Array<{ subject: string }> };
    expect(res.messages.map((m) => m.subject)).toEqual(['late']);
  }, 20000);

  it('requires a session identity for inbox operations', async () => {
    const anonymous = await connectedClient('');
    const res = await anonymous.callTool({ name: 'check_inbox', arguments: {} });
    expect(res.isError).toBe(true);
  });
});

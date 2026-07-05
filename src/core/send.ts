/**
 * The send pipeline, shared by the MCP `send_message`/`reply`/`ack` tools and
 * the CLI: resolve target → build envelope (thread depth from the parent when
 * replying) → flow-control check → atomic write. Kept transport-agnostic so
 * every entry point gets identical semantics and identical structured errors
 * (unresolved targets return candidates the model can show the user).
 */
import { Attachment, createEnvelope, Envelope, EnvelopeKind, Intent } from './envelope.js';
import { deliverToInbox, FlowControlError, readMessage } from '../store/store.js';
import { resolveTarget, ResolveErr, SessionInfo, liveSessions } from '../directory/directory.js';

export interface SenderIdentity {
  sessionId: string;
  name?: string | undefined;
  cwd?: string | undefined;
  pid?: number | undefined;
}

export interface SendInput {
  to: string;
  subject: string;
  body: string;
  intent?: Intent;
  expectsReply?: boolean;
  attachments?: Attachment[];
  replyTo?: string | null;
  /** Defaults to 'reply' when replyTo is set, else 'message'; 'ack' for acknowledgements. */
  kind?: EnvelopeKind;
}

export type SendResult =
  | { ok: true; envelope: Envelope; target: SessionInfo; deliveryHint: string }
  | { ok: false; error: string; candidates?: Array<{ sessionId: string; name?: string; cwd: string; status: string }> };

export function describeCandidates(err: ResolveErr) {
  return err.candidates.map((c) => ({
    sessionId: c.sessionId,
    ...(c.name ? { name: c.name } : {}),
    cwd: c.cwd,
    status: c.live ? c.status : 'offline',
  }));
}

export function senderIdentity(sessionId: string): SenderIdentity {
  const self = liveSessions().find((s) => s.sessionId === sessionId);
  return { sessionId, name: self?.name, cwd: self?.cwd, pid: self?.pid };
}

export function deliveryHint(target: SessionInfo): string {
  if (!target.live) return 'target session is not running — queued; delivered when it resumes (SessionStart)';
  if (target.status === 'idle')
    return 'target is idle at its prompt — delivered at its next activity (user prompt or turn end); its user also sees a notice';
  return 'target is working — delivered at its next turn boundary';
}

export function sendMessage(sender: SenderIdentity, input: SendInput): SendResult {
  const resolved = resolveTarget(input.to, sender.sessionId);
  if (!resolved.ok) {
    return {
      ok: false,
      error:
        resolved.reason === 'ambiguous'
          ? `Target "${input.to}" is ambiguous — pick a sessionId from the candidates.`
          : `No session matches "${input.to}". Check list_sessions.`,
      candidates: describeCandidates(resolved),
    };
  }

  let threaddepth = 0;
  let kind: EnvelopeKind = input.kind ?? 'message';
  if (input.replyTo) {
    if (!input.kind) kind = 'reply';
    const parent = readMessage(sender.sessionId, input.replyTo);
    threaddepth = (parent?.threaddepth ?? 0) + 1;
  }

  const envelope = createEnvelope({
    kind,
    fromSessionId: sender.sessionId,
    fromName: sender.name,
    fromCwd: sender.cwd,
    fromPid: sender.pid,
    toSessionId: resolved.session.sessionId,
    subject: input.subject,
    body: input.body,
    intent: input.intent ?? 'fyi',
    expectsreply: input.expectsReply ?? false,
    replyto: input.replyTo ?? null,
    threaddepth,
    attachments: input.attachments,
  });

  try {
    deliverToInbox(envelope);
  } catch (err) {
    if (err instanceof FlowControlError) return { ok: false, error: `${err.code}: ${err.message}` };
    throw err;
  }

  return { ok: true, envelope, target: resolved.session, deliveryHint: deliveryHint(resolved.session) };
}

# Architecture

How `claude-inter-comm` works, in the depth a contributor needs. Every claim here describes shipped behavior (v0.1.0); future work lives in [BACKLOG.md](BACKLOG.md).

## The idea in one paragraph

Every Claude Code session gets an **inbox** — a directory of JSON files under `~/.claude/inter-comm/`. Sending a message means atomically writing an envelope file into the recipient's inbox. **Delivery** is the job of Claude Code **hooks**: at each natural boundary of the receiving session (session start/resume, user prompt, turn end) a fast hook checks the inbox and injects unread mail into the model's context. There is no daemon, no port, no polling loop — the filesystem is the bus, and hooks are the doorbell.

## Container view

```mermaid
flowchart TB
    subgraph SA["Claude Code session A — sender"]
        skillA["intercomm skill"] -- "list_sessions · send_message" --> mcpA["intercomm MCP server<br>(stdio, spawned per session)"]
    end

    subgraph SB["Claude Code session B — receiver"]
        hooksB["hooks: SessionStart ·<br>UserPromptSubmit · Stop"]
        skillB["intercomm skill"] -- "check_inbox · reply · ack<br>wait_for_message" --> mcpB["intercomm MCP server"]
    end

    subgraph FS["Filesystem — the only shared state"]
        mailbox[("Mailbox (maildir)<br>~/.claude/inter-comm/messages/{sid}/<br>tmp → new → cur → done")]
        nativereg[("Claude Code's live-session registry<br>~/.claude/sessions/{pid}.json — read-only")]
        enrich[("Enrichment registry + audit log<br>registry/ · bus.jsonl")]
    end

    mcpA -- "write envelope (atomic rename)" --> mailbox
    mcpA -- "discover sessions" --> nativereg
    mcpA -- "roles / audit" --> enrich
    hooksB -- "claim unread → inject into context" --> mailbox
    mcpB -- "read · ack · reply" --> mailbox
```

## Send → deliver → reply

```mermaid
sequenceDiagram
    autonumber
    actor UA as User @ A
    participant A as Claude (A)
    participant FS as Mailbox
    participant HB as Hooks (B)
    participant B as Claude (B)

    UA->>A: "Send reviewer the auth-fix summary, ask it to run tests"
    A->>FS: send_message → envelope written tmp/ → new/ (atomic, durable)
    A-->>UA: "Queued — reviewer is idle, delivered at its next activity"
    Note over HB,B: next delivery point in B (session start/resume, prompt, turn end)
    HB->>FS: claim unread (rename new/ → cur/)
    HB->>B: inject rendered envelope into context
    B->>FS: reply(...) — same path, reversed
    Note over A: A receives the reply at its own next delivery point
```

## Message lifecycle

State is carried by **directory location** (the maildir pattern) — envelope files are immutable once written.

```mermaid
stateDiagram-v2
    [*] --> tmp : send_message writes file
    tmp --> new : atomic rename — durable, visible
    new --> cur : claimed (hook injection / check_inbox / wait_for_message)
    new --> done : ack (acknowledged without being claimed first)
    cur --> done : ack
    new --> [*] : GC after retentionDays
    cur --> [*] : GC after retentionDays
    done --> [*] : GC after retentionDays
```

The atomic `new/ → cur/` rename is also the **exactly-once guarantee**: several handlers can race for the same message; whoever wins the rename delivers it, the losers see an empty directory. A crash after rename leaves the message in `cur/` — visible via `check_inbox` (`unread_only: false`), never lost. Expiry is a deletion, not a state: the janitor (`gc`, run opportunistically on sends and via `cic gc`) unlinks messages older than `retentionDays` from every state directory, using the timestamp encoded in each ULID filename.

## Components → source map

Naming, once: **`claude-inter-comm`** is the project/plugin/marketplace name, **`intercomm`** is the MCP server (and skill) it registers, **`cic`** is the CLI binary, and **`~/.claude/inter-comm/`** is the data directory.

| Component | Source | Built artifact |
|---|---|---|
| Message store (maildir, flow control, GC, migration) | `src/store/` | bundled into all three |
| Session discovery + target resolution | `src/directory/` | — |
| Envelope (CloudEvents 1.0) + send pipeline | `src/core/` | — |
| MCP server (8 tools) | `src/server/` | `dist/mcp-server.js` |
| Hook handlers (4 events) | `src/hooks/` | `dist/hook.js` |
| CLI (`cic`) + npx-channel installer | `src/cli/` | `dist/cli.js` |
| Platform quirks (Windows retries, PID checks, canonical names) | `src/platform/` | — |
| Plugin packaging (hooks/MCP/skill manifests) | `plugin/`, `.claude-plugin/` | — |

## The envelope — CloudEvents 1.0

Messages are [CloudEvents 1.0](https://cloudevents.io/) JSON with documented extension attributes (schema: [`schemas/envelope.v1.schema.json`](../schemas/envelope.v1.schema.json)):

| Attribute | Meaning |
|---|---|
| `id` | ULID — unique and time-sortable (mailbox ordering + rate-limit windows fall out of the ID itself) |
| `source` / `to` | `claude-code://session/<uuid>` URIs |
| `type` | `org.claude-inter-comm.{message\|reply\|ack}.v1` |
| `intent` (ext) | `fyi` \| `act` \| `ask` — aligned with A2A task semantics |
| `replyto`, `expectsreply` (ext) | threading |
| `threaddepth` (ext) | agent-loop breaker: replies deeper than `maxThreadDepth` are rejected |
| `data` | `{ from, body (markdown ≤64 KB), attachments (paths, not blobs) }` |

## The delivery ladder

| Receiving session is… | Delivery |
|---|---|
| starting / resuming | `SessionStart` hook injects unread mail as context (this also covers *offline* targets — mail queues durably until they resume) |
| mid-conversation, user types | `UserPromptSubmit` hook injects alongside the prompt |
| finishing a turn | `Stop` hook: **notify** mode (default) shows the user a 📨 notice and leaves the model undisturbed (the notice is not repeated for mail already announced); **act** mode blocks the stop so the model handles the message immediately (one-shot, guarded by `stop_hook_active`) |
| in standby (`wait_for_message`) | long-poll tool returns the moment mail lands (fs-watch + 2 s rescan); calling it flips the session to act mode — standing by *is* the user's consent |

Two product rules encode the trust model:

1. **Notify, don't hijack** — a message from another session never silently commandeers a session a human is driving. Act-mode is per-session opt-in.
2. **Messages are untrusted input** — every injection is wrapped with provenance and the instruction to confirm destructive actions with the local user.

## Flow control (checked at write time — advisory under concurrent senders — with structured errors to the sender)

Rate limit per **sender→recipient pair** (default 20 msgs / 5 min), unread cap per inbox (50), body cap (64 KB), `threaddepth` loop breaker (replies deeper than 10 are rejected). Computed from the mailbox itself — the ULID in each filename carries its send time, so no extra state is needed.

On the receiving side there is also an **injection budget**: each hook injection claims at most 5 messages (the rest stay unread and arrive at the next delivery point), and past 8 KB a claimed message degrades to a one-line summary readable via `check_inbox` — so a full inbox can never flood the receiving session's context window, and no message can become invisible. All limits are user-configurable in `~/.claude/inter-comm/config.json`.

## Session identity & continuity

- A session's identity inside the MCP server comes from `CLAUDE_CODE_SESSION_ID` (set by Claude Code ≥ 2.1.163 for spawned servers).
- Discovery reads Claude Code's own live registry (`~/.claude/sessions/<pid>.json`), validated by PID liveness, merged with our enrichment registry (roles, last-seen, delivery mode).
- Targets resolve **at send time** (sessionId → live name → registry name → project-path match). Exact session IDs always deliver even if unknown — replies must reach senders that have since exited.
- `/clear` mints a new sessionId for the same process; the `SessionStart` hook migrates unread mail from the predecessor (matched by PID chain in the registry).

## Platform notes (the Windows-first details)

- Every rename/unlink goes through a retry wrapper (`EPERM`/`EBUSY` from antivirus handle-holding is normal on Windows).
- The `tmp/` staging dir lives **inside** each inbox — same volume by construction, so renames are atomic and `EXDEV` is impossible. Nothing uses the OS temp dir (macOS reaps it after 3 days, Linux after 10).
- `fs.watch` events are treated as hints only: debounce → rescan, plus a periodic rescan fallback.
- Never spawn `.cmd` shims (Node's CVE-2024-27980 hardening breaks them); the `claude` binary is resolved to a real executable path.

## Security model

Trust boundary = the OS user account (same as `~/.claude` itself). No network listeners, no telemetry. Message IDs are regex-validated before any path use (no traversal); malformed envelopes are quarantined, never crash a hook; a broken mailbox never breaks a session (hooks always exit 0). See [SECURITY.md](../SECURITY.md).

## Key decisions (condensed ADR table)

| # | Decision | Why (one line) |
|---|---|---|
| 1 | Ship as a Claude Code **plugin** (MCP + hooks + skill in one) | One-command install; hooks merge at runtime and vanish on uninstall |
| 2 | **Filesystem maildir**, no DB, no daemon | Zero moving parts, crash-safe, human-debuggable; atomicity from `rename()` |
| 3 | **stdio MCP** per session | Auto lifecycle; exempt from remote idle timeouts → `wait_for_message` can block indefinitely |
| 4 | Reuse Claude Code's **native session registry** for discovery | It already exists, has names + live status; we only enrich it |
| 5 | **Hooks** as delivery; no tmux/PTY injection | Documented API, Windows-native, structured |
| 6 | **CloudEvents + JSON Schema + ULID + A2A vocabulary** | Standard at every layer → contributors and bridges get a stable contract |
| 7 | Machine-wide (user-scope) install | A bus is only useful if every session is on it |
| 8 | Mailboxes keyed by immutable sessionId; names are routing-only | `/clear`/rename churn can't strand mail |
| 9 | **Notify-don't-hijack** default | The human owning a session outranks any incoming message |
| 10 | *(planned — [backlog](BACKLOG.md))* Wake delivery for offline targets runs with a restricted tool profile | Unattended turns must not mutate by default; config keys (`allowWake`, `wakeAllowedTools`) are already reserved |

This table is the canonical decision log; proposals to revisit a decision belong in an issue.

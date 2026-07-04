# claude-inter-comm

**Message bus between Claude Code sessions on one machine.** Discover your running sessions, hand off summaries and instructions between them, and receive with push-style delivery — no daemon, no polling loops, Windows-first.

```text
Session A (repo 1)                          Session B (repo 2)
"Send reviewer a summary of the     ──►     📨 arrives in B's context at its next
 auth fix and ask it to run the             turn boundary / prompt / resume —
 integration tests"                         B acts on it and replies back to A
```

## How it works

- **Discovery** reads Claude Code's own live-session registry — every running session, by name, project folder, and idle/working status.
- **Transport** is a durable maildir-style file mailbox under `~/.claude/inter-comm/` (atomic renames, crash-safe, human-inspectable). No ports, no daemon.
- **Messages** are [CloudEvents 1.0](https://cloudevents.io/) JSON envelopes — a CNCF-standard format any tool can produce or consume.
- **Delivery** rides Claude Code hooks: turn boundaries, prompt submits, and session starts become delivery points; a standby mode (`wait_for_message`) gives real-time pipelines.
- **Safety**: incoming messages are rendered as *untrusted content from another agent* — the receiving session confirms with its user before destructive actions, and never auto-acts unless that session opted into standby. Rate limits, inbox caps, and a thread-depth loop-breaker bound agent-to-agent feedback.

## Prerequisites

- **Node.js ≥ 20** (`node --version`)
- Claude Code ≥ 2.1.x

## Install (plugin — recommended)

```bash
claude plugin marketplace add <org>/claude-inter-comm     # or a local path to this repo
claude plugin install claude-inter-comm@claude-inter-comm
```

Restart your sessions (or open new ones). That's it — machine-wide, every project.

## Use

Name your sessions so they're easy to target:

```bash
claude -n reviewer      # or /rename inside a session
```

Then just talk:

- *"Send reviewer a summary of this bug and ask it to write a failing test."*
- *"Check my inter-comm inbox."* (also happens automatically — new mail is injected at the next delivery point, with a 📨 notice when the session is mid-conversation)
- *"What other sessions are running?"*
- *"Stand by for instructions from the other sessions."* (turns this session into a worker that handles incoming requests as they arrive)

CLI escape hatch: `npx claude-inter-comm sessions | send | doctor`.

## Message envelope

CloudEvents 1.0 with documented extensions (`to`, `intent`, `replyto`, `expectsreply`, `threaddepth`) — see [DESIGN.md §5.2](DESIGN.md) and `schemas/`. `intent` is A2A-aligned: `fyi` | `act` | `ask`.

## Docs

- [DESIGN.md](DESIGN.md) — architecture, C4 diagrams, 14 ADRs
- [IMPLEMENTATION.md](IMPLEMENTATION.md) — cross-platform engineering, packaging, testing/CD, security
- [RESEARCH.md](RESEARCH.md) — prior art, standards, build-vs-buy evidence
- [docs/validation.md](docs/validation.md) — E2E and test evidence

## Security model

Local-only; the trust boundary is your OS user account. No network listeners, no telemetry. Inbound message bodies are provenance-marked and treated as data, not user authority. See DESIGN.md §7.

## License

MIT

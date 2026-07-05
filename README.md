# claude-inter-comm

**Message bus between Claude Code sessions on one machine.** Discover your running sessions, hand off summaries and instructions between them, receive with push-style delivery. No daemon, no ports, Windows-first, MIT.

```text
you, in session A (repo 1):            session B (repo 2), moments later:
                                    ┌──────────────────────────────────────┐
"Send reviewer a summary of the     │ 📨 from "session-a" — intent: act    │
 auth fix and ask it to run the ──► │ Summary of auth fix… please run the  │
 integration tests"                 │ integration tests and report back.   │
                                    └──────────────────────────────────────┘
                                        …B runs the tests, replies to A
```

## Install (once per machine)

> Prerequisite: **Node.js ≥ 20** (`node --version`) and Claude Code ≥ 2.1.163

```bash
claude plugin marketplace add <github-user>/claude-inter-comm
claude plugin install claude-inter-comm@claude-inter-comm   # plugin@marketplace (both are named claude-inter-comm)
```

That's it — the plugin installs at user scope, so **every session in every project** on the machine gets the capability (sessions started after the install, or after `/reload-plugins`).

<details>
<summary>Installing from a local clone</summary>

```bash
git clone https://github.com/<github-user>/claude-inter-comm && cd claude-inter-comm
npm install && npm run build
claude plugin marketplace add .
claude plugin install claude-inter-comm@claude-inter-comm
```
</details>

## Use

Name your sessions so they're easy to target (`claude -n reviewer`, or `/rename` inside a session), then just talk:

| You say | What happens |
|---|---|
| *"Send reviewer a summary of this bug and ask it to write a failing test."* | Composes a self-contained message, resolves the target, delivers it durably; you get a delivery status |
| *"What other sessions are running?"* | Lists sessions by name, project folder, idle/working status |
| *"Check my inter-comm inbox."* | Reads mail — though usually you won't need to ask: mail is injected automatically at the next session start or prompt, and a 📨 notice appears when a turn ends with mail waiting |
| *"Stand by for instructions from other sessions."* | Turns the session into a worker that handles incoming requests in near-real-time |

CLI escape hatch (runs straight from the repo — not yet on npm): `npx github:<github-user>/claude-inter-comm doctor` (also `sessions`, `send`, `inbox`, `status`, `gc`).

## How it works (30 seconds)

Sending writes an immutable [CloudEvents 1.0](https://cloudevents.io/) envelope into the recipient's **maildir-style inbox** under `~/.claude/inter-comm/` (atomic rename = durable, claimed exactly once). Claude Code **hooks** deliver: at the receiving session's natural boundaries, a fast handler claims unread mail and injects it into context — or, at turn end, notifies the user first (sessions never auto-act on another session's instructions unless opted into standby). Discovery reads Claude Code's own live-session registry. No daemon, no ports — the filesystem is the bus.

Safety is designed in: incoming messages are rendered as *untrusted content from another agent* (the receiving session confirms with its user before destructive actions and never auto-acts unless that session opted into standby), and rate limits + inbox caps + a thread-depth loop-breaker bound agent-to-agent feedback.

**Full picture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · roadmap: [docs/BACKLOG.md](docs/BACKLOG.md) · test evidence: [docs/validation.md](docs/validation.md)

## Scope & limitations

Be clear about what this is (and isn't) before installing:

- **Same computer only.** Sessions must run on the same machine under the **same OS user** — the bus is the local filesystem. No cross-machine, no cloud relay (future idea: [backlog](docs/BACKLOG.md)).
- **Claude Code sessions only.** Other agent CLIs (Codex, Cursor, Gemini) can't join yet — the message format is deliberately tool-agnostic, so adapters are a welcome contribution.
- **Delivery is near-real-time, not interrupt-driven.** Mail is injected at the receiving session's next session start/resume or user prompt; when a turn ends with mail waiting, the user gets a 📨 notice (standby/act-mode sessions handle it immediately instead). A fully **idle** session sitting at its prompt won't wake up on its own; for real-time handling, put the receiving session in standby mode (*"stand by for instructions"*). True idle-push is the top Phase-2 item.
- **Sessions must have started after the install** (or after `/reload-plugins`) to have the capability.
- **Node.js ≥ 20 must be on the machine** — the MCP server and hooks are Node programs (Claude Code's own bundled runtime isn't exposed).
- Messages target top-level sessions, not subagents; bodies are capped (64 KB default) and attachments are passed as local file paths, not copies.

## Status

v0.1.0 — implemented, 32-test suite green (unit / MCP integration / hook contract / cross-process concurrency), end-to-end validated on Windows 11 with the real Claude CLI. Desktop-app and IDE-extension sessions should participate too (the plugin is user-scope) — validated on terminal sessions so far. CI runs the full suite on ubuntu/windows/macos; hands-on validation to date is Windows. Field reports welcome.

## Contributing

PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for setup (2 commands), architecture orientation, and the test bar. Good first issues live in [docs/BACKLOG.md](docs/BACKLOG.md).

## Security

Local-only; trust boundary is your OS user account. No network listeners, no telemetry. Report vulnerabilities per [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

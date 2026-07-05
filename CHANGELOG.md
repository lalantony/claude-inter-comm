# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [0.1.0] — 2026-07-04

Initial release.

### Added

- **Maildir message store** under `~/.claude/inter-comm/` — atomic, crash-safe, exactly-once claims; CloudEvents 1.0 envelopes (ULID ids, A2A-aligned `intent` vocabulary); audit log; retention GC.
- **Session directory**: discovery via Claude Code's native live-session registry (PID-validated) + enrichment registry; send-time target resolution by sessionId, name, or project path with never-fuzzy ambiguity handling.
- **MCP server** (stdio, per session) with 8 tools: `list_sessions`, `send_message`, `check_inbox`, `reply`, `ack`, `get_message_status`, `wait_for_message` (long-poll standby), `register_session`.
- **Hook delivery ladder**: SessionStart (inject queued mail + `/clear` predecessor migration), UserPromptSubmit (inject), Stop (notify mode with 📨 notice / opt-in act mode with one-shot continuation), SessionEnd (registry hygiene).
- **Flow control**: per-sender rate limit, unread cap, body cap, thread-depth loop breaker — structured errors to the sender.
- **Plugin packaging** (`.claude-plugin/` + `plugin/`): MCP server, hooks, and the `intercomm` skill install with two commands, machine-wide.
- **`cic` CLI**: `sessions`, `send`, `inbox`, `status`, `doctor`, `gc`, plus a secondary source-install channel (`install`/`uninstall` with surgical settings.json merge and backup; not yet published to npm — run via `npx github:…`).
- Windows-first platform layer: EPERM/EBUSY rename retries, PID liveness checks, canonical lowercase names, same-volume staging.
- Test suite: 32 tests across unit / MCP in-memory integration / hook subprocess contract / cross-process concurrency.

[0.1.0]: https://github.com/<github-user>/claude-inter-comm/releases/tag/v0.1.0

# Validation record

## E2E — full bidirectional message loop (2026-07-04, Windows 11, Claude Code v2.1.200)

Real `claude` CLI, real plugin loaded via `--plugin-dir`, model `haiku`, two sessions (each resumed once) in a `%TEMP%` scratch project.

| Step | Action | Result |
|---|---|---|
| 1 | Receiver session B started (`claude --plugin-dir . -p --session-id <B>`) | ✅ SessionStart hook registered B in `~/.claude/inter-comm/registry/` (pid, auto-derived name `e2e-31`, cwd); SessionEnd marked it ended |
| 2 | Sender session A: *"use send_message to send session `<B>` …"* | ✅ Model called the tool; target resolved (reported B's name); envelope `01KWP21DQH…` written to B's `new/`; delivery hint correct ("not running — queued, delivered when the session resumes") |
| 3 | B resumed (`claude -p --resume <B>`) | ✅ SessionStart hook **injected the message into context automatically**; B identified sender + message id, called the `reply` tool with exactly `GREEN-LIGHT` |
| 4 | A resumed | ✅ Hook injected the reply; A quoted the exact body, sender session, message id, and `replyTo` linkage |

## Test suite (same date)

`npm test` → **31/31 green**: unit (ulid, envelope, store incl. flow-control caps, migration, GC), integration (MCP server over `InMemoryTransport` — full tool surface, send/receive/reply/status, structured error candidates, wait_for_message immediate + late-arrival wake, identity requirement), hook binary as real subprocess (UserPromptSubmit injection + claim, Stop notify/act modes, no-re-nag, loop guard, /clear predecessor migration, malformed-stdin resilience, latency budget), cross-process concurrency (4 writer processes racing a claimer: 160/160 delivered exactly once, zero torn reads).

Two real bugs caught by the suite before E2E: module-level session identity shared across server instances; reply-to-exited-sender failing resolution (now: exact-UUID targets always queue).

## Phase-0 spikes

| ID | Result |
|---|---|
| S3 Stop-hook semantics | ✅ `decision:block` forces immediate handling (model output exactly the requested token); second Stop fires with `stop_hook_active: true` → one-shot confirmed, no loop; `systemMessage` renders to the user |
| S5 MCP session identity | ✅ `CLAUDE_CODE_SESSION_ID` present in CC-spawned MCP server env (also `CLAUDE_PROJECT_DIR`) |
| S6 NTFS maildir atomicity | ✅ pre-validated (200/200 stress) + re-validated continuously by the concurrency test |
| S7 session-ID lifecycle | Partially: migration path implemented + tested against simulated `/clear` (registry/pid chain). Live interactive `/clear` verification pending first real-usage session |
| S8 plugin channel on Windows | ✅ `--plugin-dir` loads hooks + MCP server (namespaced `mcp__plugin_claude-inter-comm_intercomm__*`) + skill in headless mode; hooks fire in `-p` sessions. Marketplace-install path pending first real install |
| S1 channels vs Monitor push, S2 concurrent-resume race, S4 watchPaths | Deferred to Phase 2 (idle-push mechanism selection); wake path is gated to not-running sessions in the interim |

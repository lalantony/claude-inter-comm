# Backlog

Future features and open work, roughly ordered. Pick one up by opening an issue first (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

## Phase 2 — push & polish

- [ ] **Idle-session push**: deliver into a fully idle session with no user input. Two candidate mechanisms to spike and compare: Claude Code **channels** (`claude/channel` MCP capability — official, but research-preview and launch-flag-gated for custom servers) vs the **Monitor/background-task** technique. Decision doc + implementation.
- [ ] **OS toast notifications** on new mail (Windows: PowerShell 5.1 WinRT toast — not `pwsh`, which lacks WinRT projection; macOS: `osascript` — note Sequoia silently drops it without terminal notification permission; Linux: `notify-send` when a session bus exists). Feature-detect once, spawn detached, any failure is a silent no-op — never blocks or delays the mailbox write.
- [ ] **`FileChanged` mid-turn delivery**: SessionStart declares `watchPaths` on the inbox so mail arriving *during* a long turn is injected without waiting for the turn boundary.
- [ ] **Wake delivery** (`deliver: "wake"`): headless `claude -p --resume` turn for offline targets, in a restricted tool profile (read-only + reply/ack). The config plumbing (`allowWake`, `wakeAllowedTools`) exists; the spawn path needs building + the concurrent-resume race spike (S2).
- [ ] **Broadcast / group addressing** ("all sessions in repo X") with fan-out flow control.
- [ ] **Blobs dir** for >64 KB generated payloads (`managed: true` attachments, GC'd with their message).
- [ ] **`cic tui`** — terminal inbox viewer.

## Release engineering

- [ ] GitHub Actions: extend CI with the gated real-`claude` e2e job (main/nightly only, spend-capped API key, never on fork PRs).
- [ ] npm publish via changesets + trusted publishing (OIDC, provenance). Release script must bump `package.json`, `.claude-plugin/plugin.json`, and `marketplace.json` in lockstep — **plugin users only receive updates when `plugin.json` version bumps**.
- [ ] `release` branch with committed `dist/` so git-based marketplace installs need no build step; `stable`/`latest` marketplace channels.
- [ ] Submit to the community plugin marketplace (anthropics/claude-plugins-community).
- [ ] MCP Inspector CLI smoke test against the packed tarball in CI (catches packaged-artifact stdio bugs).

## Validation tails

- [ ] **S7 live check**: interactive `/clear` with queued unread mail — verify predecessor migration end-to-end (implemented + unit/subprocess-tested; not yet observed in a live interactive session).
- [ ] Marketplace-install path parity check vs `--plugin-dir` (tool namespacing, `${CLAUDE_PLUGIN_ROOT}` across updates).
- [ ] macOS + Linux run of the full test suite (CI covers it; one manual smoke each).

## Phase 3 — expansion (design-gated)

- [ ] **Cross-tool adapters**: the CloudEvents envelope is tool-agnostic — adapters for Codex CLI / Gemini CLI / custom agents to join the same mailbox.
- [ ] **Cross-machine relay**: same envelope over an authenticated transport; A2A-compatible addressing. Only if Anthropic's native features don't cover it by then.
- [ ] **Stable agent identities** that outlive sessions (durable addresses), if users ask for them.

## Standing watch

- [ ] Track Anthropic releases each minor: native cross-session messaging (issue [#24798](https://github.com/anthropics/claude-code/issues/24798)), channels GA, agent-teams evolution. Any of these may let us delete code — that's a good outcome; this project's durable value is the Windows-first reliability, cross-tool envelope, and durable queues.

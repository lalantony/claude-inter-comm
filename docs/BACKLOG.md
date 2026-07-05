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

## Known issues (field-observed)

- [ ] **Session identity can fork between Claude Code's registry and the live process.** Observed on a desktop-managed session after rename/reload: the native registry keeps the session's *old* id (with its display name), while the running process — and therefore our MCP server via `CLAUDE_CODE_SESSION_ID` — continues under a *new* id. Consequences today: the session appears in its own `list_sessions` (caller-exclusion misses), its outgoing mail loses name/cwd enrichment, and — the real risk — **mail addressed to it by name resolves to the old id's inbox, which the live process never reads**. Direct id-based replies are unaffected. Fix direction: reconcile identities by PID at server/hook startup (the registry entry and the env id share a process), merge them in the enrichment registry, and claim both inboxes — an extension of the ADR-12 continuity design to env-vs-registry divergence. Until then, resolution treats a same-PID registry entry as an alias of the live session.

## Validation tails

- [ ] **S7 live check**: interactive `/clear` with queued unread mail — verify predecessor migration end-to-end (implemented + unit/subprocess-tested; not yet observed in a live interactive session).
- [ ] Marketplace-install path parity check vs `--plugin-dir` (tool namespacing, `${CLAUDE_PLUGIN_ROOT}` across updates).
- [ ] macOS + Linux run of the full test suite (CI covers it; one manual smoke each).

## Phase 3 — expansion (design-gated)

- [ ] **Cross-tool adapters**: the CloudEvents envelope is tool-agnostic — adapters for Codex CLI / Gemini CLI / custom agents to join the same mailbox.
- [ ] **Cross-machine relay — architecture sketched, build gated on demand.** Claude Code supports remote MCP servers by URL (HTTP with OAuth 2.0/Bearer, SSE, and WebSocket — WS explicitly "suits remote MCP servers that push events to Claude unprompted"), so a hosted bus is feasible. The right shape is local-first with a sync bridge:
  - The local maildir + hooks stay exactly as they are — delivery into a session is inherently local, and hooks must stay fast and offline-safe (no network call per turn).
  - A per-machine bridge replicates envelopes between the local mailbox and a relay over outbound WSS. CloudEvents was chosen for exactly this: the envelope crosses machines unchanged, and addressing extends the URI scheme (e.g. `claude-code://machine/<id>/session/<uuid>`).
  - Remote long-polls fight Claude Code's 5-minute idle abort for remote tool calls (needs MCP progress notifications) — one more reason the bridge, rather than the session, should hold the cloud connection.
  - Step 1 is a self-hosted relay (single Docker container; state on a host bind mount) for one person/team across their own machines, with shared-token/mTLS auth. Multi-tenant hosting only if self-host shows pull.
  - The hard part is the trust model: crossing machines breaks the same-OS-user boundary — authN/authZ (who may message whom), tenant isolation, transport encryption, and a much stricter prompt-injection posture (messages now arrive from other people; act-mode must default off across trust boundaries).
  - Watch Anthropic first: Remote Control is adjacent and cross-machine needs keep appearing upstream (see [#24798](https://github.com/anthropics/claude-code/issues/24798) and its duplicates) — Claude-only cross-machine flow is the most sherlockable part; the durable value here is cross-tool + self-host.
- [ ] **Stable agent identities** that outlive sessions (durable addresses), if users ask for them.

## Standing watch

- [ ] Track Anthropic releases each minor: native cross-session messaging (issue [#24798](https://github.com/anthropics/claude-code/issues/24798)), channels GA, agent-teams evolution. Any of these may let us delete code — that's a good outcome; this project's durable value is the Windows-first reliability, cross-tool envelope, and durable queues.

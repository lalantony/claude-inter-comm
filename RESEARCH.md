# Research Report — Inter-Session Communication for Claude Code

> Companion to [DESIGN.md](DESIGN.md). Compiled 2026-07-04 from web research (two parallel research agents)
> plus hands-on POCs on this machine (Windows 11, Claude Code v2.1.199/2.1.200).

## 1. Prior art — existing tools

### 1.1 Purpose-built inter-session messaging

| Project | Approach | Delivery | Windows | Verdict |
|---|---|---|---|---|
| [claude-code-inter-session](https://github.com/yilunzhang/claude-code-inter-session) (yilunzhang) | Claude Code plugin; local WebSocket bus on `127.0.0.1:9473`, bearer token in `~/.claude/data/inter-session/token`; sessions self-register via slash command | **Push** via Claude Code's Monitor tool — ms latency, zero polling | **No — Unix only** | Architecturally the closest design to ours; unusable on Windows, small (20★) |
| [mcp_agent_mail](https://github.com/Dicklesworthstone/mcp_agent_mail) (~2,000★) | MCP server (FastMCP/HTTP :8765) + SQLite FTS5 + Git-backed archive; 34 tools incl. `register_agent`, `send_message`, `fetch_inbox`, advisory file leases; cross-tool (Cursor, Windsurf, OpenCode) | **Polling** only — agents must remember to `fetch_inbox()` | Weak (bash/uv installer, Unix-assumed) | Most mature mailbox; no push, heavy install, no session discovery from Claude Code's own registry |
| [session-bridge](https://github.com/PatilShreyas/claude-code-session-bridge) ([blog](https://blog.shreyaspatil.dev/session-bridge-i-made-two-claude-code-sessions-talk-to-each-other/)) | Pure bash+jq file mailbox in `~/.claude/session-bridge/`; manual 6-char ID pairing | Polling loop every 3 s via a skill | Bash-dependent | Validates the file-mailbox pattern and documents *why* naive hooks/`claude -p` auto-responders were abandoned; latency and manual pairing are the pain |
| [Pigeon skill](https://github.com/0xDarkMatter/claude-mods/blob/HEAD/skills/pigeon/SKILL.md) | Skill + shared SQLite DB `~/.claude/pmail.db` | Poll-on-demand ("check mail") | Yes | Simplest thing that works; recipient never notices mail on its own |
| [JSON-file DIY pattern](https://dev.to/non4me/how-i-made-two-claude-code-instances-talk-to-each-other-with-json-files-obviously-22a5) | Shared JSON files | Polling | Yes | Blog-post scale |

### 1.2 tmux-injection orchestrators

[Tmux-Orchestrator](https://github.com/Jedward23/Tmux-Orchestrator), [claude-tmux-orchestration](https://github.com/primeline-ai/claude-tmux-orchestration), [orchestrator](https://github.com/MatchaOnMuffins/orchestrator) — deliver by literally typing (`tmux send-keys`) into the other pane. Fragile (input-buffer races, breaks on permission dialogs, unstructured text, `capture-pane` polling to read replies) and **a non-starter on Windows** (no tmux). Ruled out as a delivery tier.

### 1.3 Multi-session managers (no messaging)

[claude-squad](https://github.com/smtg-ai/claude-squad) (8k★), [ccmanager](https://github.com/kbwo/ccmanager) — parallel session management for a human operator; no agent-to-agent messaging.

### 1.4 Heavy orchestration frameworks

[Ruflo/claude-flow](https://github.com/ruvnet/ruflo) (~59k★), [parruda/claude-swarm & swarm](https://github.com/parruda/swarm) (agents exposed to parents as MCP tools), [ccswarm](https://github.com/nwiizo/ccswarm), [metaswarm](https://github.com/dsifry/metaswarm). All *own* the agents they spawn — none connects two **independently started** interactive sessions. Notably [ClaudeSwarm](https://github.com/oakencore/ClaudeSwarm) is archived with a README saying Claude Code natively adopted the pattern.

### 1.5 Demand signal

- [anthropics/claude-code#24798](https://github.com/anthropics/claude-code/issues/24798) — "Inter-session communication for multi-Claude workflows" — open since Feb 2026, no Anthropic response.
- [#37213](https://github.com/anthropics/claude-code/issues/37213) closed as duplicate; workarounds discussed are tmux MCP hacks.
- [#15553](https://github.com/anthropics/claude-code/issues/15553), [#27441](https://github.com/anthropics/claude-code/issues/27441) — VS Code `sendText`/inter-agent injection requests.

## 2. Industry standards

| Standard | State (mid-2026) | Fit |
|---|---|---|
| **MCP** | De-facto standard; stdio + Streamable HTTP + WS transports; tools/resources/prompts/notifications/elicitation | **Chosen packaging.** Caveat: request/response from the model's perspective — a server cannot spontaneously make the agent take a turn (except via the channels capability, below) |
| **A2A (Agent2Agent)** | Linux Foundation, v1.2, 150+ orgs ([press](https://www.linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year)); HTTP + JSON-RPC/SSE, signed Agent Cards, task lifecycle | Overkill for same-machine; borrow its **task/message lifecycle vocabulary** and keep a future cloud relay A2A-compatible |
| **ACP (IBM/BeeAI)** | [Merged into A2A](https://lfaidata.foundation/communityblog/2025/08/29/acp-joins-forces-with-a2a-under-the-linux-foundations-lf-ai-data/) Aug 2025 — dead as a separate standard | N/A |
| **AGNTCY / SLIM** | Linux Foundation, datacenter-scale agent infrastructure | Irrelevant for same-machine |
| **OpenAI** | No local IPC standard; handoffs are in-process | Nothing to reuse |

## 3. Claude Code native capabilities (v2.1.200)

### 3.1 Live-session registry — verified locally ✅

`~/.claude/sessions/<pid>.json`, one file per running process:

```json
{"pid":25900,"sessionId":"6d25003b-...","cwd":"E:\\dev\\livekit","startedAt":1783089780609,
 "version":"2.1.199","peerProtocol":1,"kind":"interactive","entrypoint":"cli",
 "name":"Voice-Tester","status":"idle","statusUpdatedAt":1783128792887}
```

Gives session ID, **user-assigned name** (`claude -n` / `/rename`), cwd, live `idle`/working status, entrypoint (cli/desktop). Stale entries detectable via PID + `procStart` (guards PID reuse). Also: `claude agents --json` (v2.1.196+) lists running sessions; `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl` transcripts + `summary` lines for historical titles; `~/.claude/history.jsonl` global prompt history.

### 3.2 Hooks — 30 events ([docs](https://code.claude.com/docs/en/hooks))

All receive `session_id`, `transcript_path`, `cwd`. Context-injection points that matter here:

| Hook | Injection | Use in this project |
|---|---|---|
| `SessionStart` | `additionalContext`, `watchPaths` declaration | Register session; inject unread messages; watch mailbox |
| `UserPromptSubmit` | `additionalContext`/stdout alongside next prompt | Deliver on next user interaction |
| `Stop` | `decision:"block"` + `reason` forces Claude to continue; or `additionalContext` | **Every turn-end is a delivery point** — new mail arrives as a forced continuation |
| `FileChanged` | `additionalContext` when a `watchPaths` file changes | Event-driven mid-turn delivery when mailbox file changes |
| `SessionEnd` | — | Deregister |

Limit: no hook fires on a fully idle session; hooks alone cannot wake it.

### 3.3 Channels ([docs](https://code.claude.com/docs/en/channels), [reference](https://code.claude.com/docs/en/channels-reference)) — research preview, v2.1.80+

A stdio MCP server declaring `capabilities.experimental["claude/channel"]` can emit `notifications/claude/channel`; the payload lands in the model's context as a `<channel>` block and **wakes a fully idle session with no user input**. Events queue in order while the session is busy. Two-way via a normal `reply` tool. Friction: custom channel servers currently need `claude --dangerously-load-development-channels server:<name>` at launch (allowlist-gated during preview) and claude.ai/Console auth (not Bedrock/Vertex).

### 3.4 Headless resume — verified locally ✅

`claude -p --resume <session-id> "prompt"` is the [documented](https://code.claude.com/docs/en/headless) way to run a follow-up turn on an existing session from a script (`--output-format json` for structured replies). POC on this machine: created a session with `--session-id`, resumed it, full conversation memory retained. Caution: resuming a session that is **simultaneously open interactively** interleaves writes into one transcript — use `--fork-session`, or reserve plain resume for sessions that are not running.

### 3.5 Agent Teams ([docs](https://code.claude.com/docs/en/agent-teams)) — experimental

`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`: a lead spawns teammates (full Claude Code processes) with a built-in push `SendMessage` mailbox (`~/.claude/teams/`, `~/.claude/tasks/`). **Scoped to one team per lead session — cannot join or message an independently started session.** In-process mode works on Windows Terminal. Proves Anthropic's own file-mailbox + push architecture; not reusable for our topology.

### 3.6 Desktop-app session tools — verified locally ✅

The desktop harness exposes `list_sessions` / `send_message` / `search_session_transcripts` MCP tools (message arrives in the target as a user turn labelled "From {title}", always behind a user confirmation). **POC finding: `list_sessions` returned only desktop-managed sessions — it did not list the live CLI session running on this machine.** Plain CLI sessions get none of these tools. This is precisely the gap this project fills.

### 3.7 Internal daemon (context only)

`~/.claude/daemon/` runs a supervisor that manages background sessions over **Windows named pipes** (`\\.\pipe\cc-daemon-<hash>-{rv,pty}-<short>`) with auth keys, and resumes sessions with a hidden `--reply-on-resume` flag. Undocumented internals — evidence that PTY-over-named-pipe injection works on Windows, but not a stable API to build on.

## 4. Local POC results (this machine, 2026-07-04)

| # | Hypothesis | Result |
|---|---|---|
| 1 | Running sessions are enumerable with names + status | ✅ `~/.claude/sessions/<pid>.json` matches live `claude` PIDs; includes `name`, `status`, `cwd`, `sessionId` |
| 2 | A headless turn can be appended to an existing session with memory | ✅ `claude -p "…" --session-id <uuid>` then `claude -p --resume <uuid> "…"` — second turn recalled the first exactly |
| 3 | A hook can inject an inbox file into the model's context | ✅ `UserPromptSubmit` hook `cat`-ing `inbox.txt` — model reported the planted codeword (`ZEBRA-77`) |
| 4 | Desktop `send_message` covers CLI sessions | ❌ `list_sessions` omitted the live CLI session — gap confirmed |
| 5 | Channels wake an idle session | ⏳ Not yet run (needs launch-flag setup) — scheduled as Phase 0 spike S1 in DESIGN.md |
| 6 | Maildir is atomic under concurrency on NTFS | ✅ 4 writer processes × 50 msgs racing a claiming reader: 200/200 claimed, 0 parse errors, 0 rename races |
| 7 | `fs.watch` is fast enough for real-time delivery on Windows | ✅ rename event observed in <1 ms |
| 8 | Hook latency budget is achievable | ✅ Node cold spawn ~55 ms + no-mail dir check ~0.05 ms ≈ 60 ms total (<100 ms budget) |
| 9 | `process.kill(pid, 0)` is a reliable liveness probe on Windows | ✅ OK for live PID, `ESRCH` for dead |
| 10 | All users have npx for a one-command install | ❌ This machine's `claude` is the **native-installer Bun binary** (`~/.local/bin/claude.exe`) — such installs ship no Node/npm/npx → plugin marketplace must be the primary channel (IMPLEMENTATION.md §1.2) |
| 11 | Native `SendMessage` already reaches independently-started CLI sessions | ❌ Tested 2026-07-04: `SendMessage` to the live CLI session "Voice-Tester" → *"No agent named 'Voice-Tester' is currently addressable"* — native messaging only reaches agents/teammates the sender spawned. Gap confirmed on v2.1.200 |

## 5. Build-vs-buy verdict (final sweep, 2026-07-04)

Dedicated pre-build due diligence: three parallel research passes (fresh competitor sweep, adjacent/extendable tools, Anthropic-native trajectory) plus local POCs. Full agent reports archived in the session; synthesis:

### 5.1 Fresh competitor sweep — gap still open

New entrants found since the §1 survey, all failing ≥2 of our five requirements (independent sessions / Windows / push / one-command install / production quality):

| Candidate | Standing | Fatal gaps | Verdict |
|---|---|---|---|
| [claude-peers-mcp](https://github.com/louislva/claude-peers-mcp) (louislva) | **2,142★, 286 forks** — the viral proof of demand | **Unmaintained since 2026-04** (7 commits, 60 open issues), **no LICENSE file**, two open Windows-breaking bugs (SQLite lock, silent message loss), Bun + clone + `--dangerously-load-development-channels` install | Mine for design; not adoptable |
| [cc2cc](https://github.com/non4me/cc2cc) | 11★, closest requirements match (has a Windows Task Scheduler template) | Toy scale, poll-hybrid, dev-flag-gated, stale since March | Ideas only |
| [bobnet-mcp](https://github.com/cath42/bobnet-mcp) | 3★ — literally our pitch | Unix sockets, Windows explicitly deferred, dead | Ignore |
| Long tail (~8 repos: claude-session-bus, cc-messagebus, claude-broker, agentwire, claude-bus, claude-code-mailbox, …) | 0–4★ single-author experiments | All | Ignore — but confirms demand |
| npm registry + official/community plugin marketplaces | — | No published package or marketplace plugin does inter-session messaging (marketplace "messaging" plugins are all Telegram/Discord/Slack bridges) | — |

Adjacent infrastructure: [mcp_agent_mail_rust](https://github.com/Dicklesworthstone/mcp_agent_mail_rust) now has native Windows binaries but remains **poll-based** (no push into a live session — the hard part we'd still build); Redis/NATS-MCP + a skill fails the same way (no push, no session discovery); A2A local implementations assume agents are servers, not interactive CLI sessions.

### 5.2 The two extend candidates, assessed

- **[claude-code-inter-session](https://github.com/yilunzhang/claude-code-inter-session)** (MIT, 20★): our exact concept, shipped for Unix, with a notable technique — push via the built-in **Monitor tool** with *no* channels flag. Extending = contributing an entire Windows port of a WebSocket-daemon architecture that contradicts our ADRs (daemon, port, token file), to a bus-factor-1 repo.
- **[claude-peers-mcp](https://github.com/louislva/claude-peers-mcp)**: 2.1k stars but **no license (legal blocker for contribution), inactive maintainer, daemon + Bun + dev-flag stack**.
- **Hedge adopted instead of betting on either**: file Windows-support issues on both and watch maintainer engagement for a week in parallel with Phase 0 (Backlog item 7). If a maintainer revives with a license and appetite for our requirements, reassess; evidence says the saved effort is small (store/tools are the easy 30%; the Windows push layer we'd contribute *is* our product).

### 5.3 Sherlock risk (Anthropic ships it natively)

Assessment: **MEDIUM-HIGH and rising.** Evidence trail in the changelog (2.1.150→2.1.200): implicit team per session (2.1.178), "readable default names … easier to identify and **message**" (2.1.196), "**Hardened cross-session messaging** via `SendMessage`" (2.1.166) + TMPDIR fix (2.1.162), `CLAUDE_CODE_SESSION_ID` exposed to MCP servers (2.1.163), daemon + `claude agents --json` registry, and the Desktop app already shipping `list_sessions`/`send_message`. Canonical request [#24798](https://github.com/anthropics/claude-code/issues/24798) is open with active dupe-triage but zero maintainer commitment. **POC (2026-07-04, v2.1.200): native `SendMessage` cannot address an independently-started CLI session** (§4 row 11) — the gap exists today. Probability estimate: ~40–50% an experimental/flagged native version within 3 months; ~75–85% within 12 months — likely Claude-only, same-machine, weakest on Windows.

**Surviving differentiators if/when native ships**: Windows-first reliability, cross-tool CloudEvents envelope (Codex/Gemini/custom agents), cross-version support, durable queues (native mailboxes die with the session), and later cross-machine. The design's "thin glue over native primitives" shape (§5 conclusion 2) is exactly the right sherlock posture: a native ship demotes this project to the interop/durability adapter instead of killing it.

### 5.4 Verdict

**BUILD — the gap is real, demand is proven (2.1k stars on an abandoned attempt + a steady stream of 0-star clones + open canonical issue), and no adoptable/extendable base survives scrutiny.** Conditions attached: (a) run the upstream-engagement hedge in parallel (§5.2); (b) keep Phase 1 thin and lean into surviving differentiators; (c) Phase 0 spike S1 now compares **channels push vs. Monitor-tool push** (the no-flag technique proven by inter-session); (d) re-check #24798 and the changelog at every Claude Code minor.

## 6. Conclusions feeding the design

1. **The gap is real and demanded** (#24798): messaging between *independently started* sessions, Windows-native, with push delivery. Nothing existing covers it.
2. **Reuse, don't reinvent:** Claude Code already provides discovery (`~/.claude/sessions/`), context injection (hooks), true push (channels), and offline delivery (`-p --resume`). The project is mostly *glue*: a shared mailbox + an MCP tool surface + hook wiring + a skill for UX.
3. **MCP is the right packaging; A2A is the right vocabulary; tmux is the wrong tier.**
4. Best ideas to borrow: push-first design (claude-code-inter-session), durable readable mailbox + agent identities (mcp_agent_mail), atomic file-state transitions (session-bridge).

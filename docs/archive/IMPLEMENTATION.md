# IMPLEMENTATION — Claude Inter-Comm

**Engineering guide: cross-platform details, packaging, install lifecycle, testing, CI/CD, and security hardening.**

| | |
|---|---|
| Status | Draft for review — v0.1, 2026-07-04 |
| Companion docs | [DESIGN.md](DESIGN.md) (architecture & ADRs) · [RESEARCH.md](RESEARCH.md) (prior art & POC evidence) |
| Scope | Everything between the design and the first line of production code: platform engineering rules, distribution, quality pipeline |
| Audience | The implementing AI agent / contributors. Rules in **bold** are non-negotiable; deviations require a doc update first |

---

## TLDR

- **Distribution flips to plugin-first** (amends DESIGN.md ADR-011): the majority of Claude Code users installed via the **native installer and have no Node/npm/npx at all** — `claude plugin marketplace add <org>/claude-inter-comm` + `claude plugin install` is the only universal channel, and plugin hooks **merge at runtime and vanish on uninstall** (no `settings.json` surgery). `npx` becomes the secondary channel for npm-native users.
- **Node ≥ 20 is a hard *runtime* prerequisite** (our MCP server and hooks are Node programs; Claude Code's embedded Bun runtime is not exposed). `cic doctor` and the SessionStart hook must fail loudly-but-helpfully when `node` is missing.
- **Nothing lives in the OS temp folder.** macOS reaps temp after 3 days, Linux after 10, and `os.tmpdir()` is often a *different volume* (breaks atomic rename). All state — staging, messages, blobs — lives under `~/.claude/inter-comm/` with our own TTL janitor. `os.tmpdir()` is allowed only for truly disposable scratch.
- **Windows is the primary battleground**: EPERM-retry wrapper around every rename/unlink, no `.cmd`-shim spawning (CVE-2024-27980), PowerShell 5.1 (not pwsh) for toasts, `Get-CimInstance` (WMIC is removed), flat trees + capped filenames (no long-path support in Node).
- **Quality pipeline**: vitest + fast-check model-based concurrency tests + MCP `InMemoryTransport` integration + hook stdin-fixture tests + Inspector-CLI smoke on the packed tarball + gated `claude -p --bare` e2e; released via changesets → npm **trusted publishing (OIDC + provenance)**, CodeQL/dependency-review/pinned-SHA security gates.
- All platform-sensitive claims below were either **verified by POC on this machine** (marked ✅) or come from the cited research (see RESEARCH.md §4 and source links inline).

---

## 1. Runtime & compatibility requirements

### 1.1 Hard requirements

| Requirement | Version | Enforcement |
|---|---|---|
| Node.js | **≥ 20** (dev on 22 LTS) | `engines` field (advisory) + runtime `process.version` check with friendly error + `cic doctor` |
| Claude Code | **≥ 2.1.x** (pin exact minimum after Phase 0; hooks/plugin features used ship in 2.1) | `cic doctor` runs `claude --version` |
| OS | Windows 10 1607+ / macOS 13+ / mainstream Linux | CI matrix; WSL2 treated as Linux |
| Filesystem | Local volume for `~/.claude` (see §4.1 for network-FS degradation) | `doctor` warns on reparse points / network homes |

### 1.2 The Node-availability trap (critical)

Claude Code's **recommended native installer ships `claude` as a self-contained Bun-compiled binary** — no Node, no npm, no npx on PATH ([setup docs](https://code.claude.com/docs/en/setup), [analysis](https://www.frr.dev/posts/claude-code-native-build-bun/), embedded-runtime exposure is an open request: [#30465](https://github.com/anthropics/claude-code/issues/30465)). Verified on this machine: `claude` resolves to `%USERPROFILE%\.local\bin\claude.exe` ✅.

Consequences:

1. `npx …` **cannot be the primary install command** — it silently excludes the default-install cohort. → §3: plugin-first distribution.
2. Our MCP server and hook handlers still need a Node runtime. **Node ≥ 20 is a product prerequisite**, stated in README line 1 of prerequisites. When `node` is absent, the plugin's SessionStart hook must print one actionable line (`claude-inter-comm: Node.js ≥ 20 required — https://nodejs.org`) and exit 0 (never break the user's session).
3. Reserve option (Phase 2+, only if demand proves it): per-platform standalone binaries (`bun build --compile` / Node SEA) attached to GitHub Releases and referenced from the plugin's `bin/`. Significant CI + signing cost — not MVP.

### 1.3 Compatibility matrix (product features × platform)

| Capability | Windows | macOS | Linux | Notes |
|---|---|---|---|---|
| Mailbox (atomic maildir) | ✅ (EPERM retry, §4.1) | ✅ | ✅ | POC: 200/200 msgs, 0 races on NTFS ✅ |
| Live-session discovery | ✅ | ✅ | ✅ | `process.kill(pid,0)` verified on Windows ✅ |
| Hook delivery ladder | ✅ (exec-form `node …`, §5.2) | ✅ | ✅ | |
| `wait_for_message` push | ✅ (`fs.watch` <1 ms ✅) | ✅ | ✅ (+ rescan fallback) | Network FS → polling fallback |
| Toast notifications | ✅ PowerShell 5.1 WinRT | ✅ osascript (Sequoia caveat) | ✅ notify-send if present | Best-effort, §4.6 |
| Wake (`claude -p --resume`) | ✅ (binary resolution, §4.7) | ✅ | ✅ | |
| Plugin install channel | ✅ | ✅ | ✅ | Git required (ships with Claude Code usage in practice; doctor checks) |
| npx install channel | Node users only | Node users only | Node users only | Secondary |

---

## 2. Repository layout & build system

```
claude-inter-comm/
├── .claude-plugin/
│   ├── plugin.json               # plugin manifest (name, version — release-synced)
│   └── marketplace.json          # single-plugin marketplace (repo root = marketplace)
├── plugin/                       # plugin component roots (referenced by plugin.json paths)
│   ├── skills/intercomm/SKILL.md
│   ├── hooks/hooks.json          # exec-form: node ${CLAUDE_PLUGIN_ROOT}/dist/hook.js <event>
│   └── .mcp.json                 # node ${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.js
├── src/
│   ├── store/                    # C1: maildir, envelope, flow control, GC, migration
│   ├── directory/                # C2: session discovery + resolution
│   ├── server/                   # C3: MCP server (tools)
│   ├── hooks/                    # C4: one entry, event subcommands
│   ├── cli/                      # C5: cic (install/uninstall/doctor/send/sessions)
│   └── platform/                 # §4 helpers: retryFs, watcher, presence, notify, spawnClaude, paths
├── schemas/                      # CloudEvents extension + data JSON Schemas (public contract)
├── dist/                         # tsup output — COMMITTED? No: built in CI, shipped in npm pack & plugin release branch (see §3.4)
├── test/                         # unit/, property/, integration/, concurrency/, e2e/, fixtures/
├── docs/                         # DESIGN.md, RESEARCH.md, IMPLEMENTATION.md, spikes/, validation.md
└── .github/workflows/            # pr.yml, main.yml, release.yml, codeql.yml, nightly.yml
```

Build rules:

- **tsup, ESM-only, `target: node20`, fully bundled** single files per entry (`cli.js`, `mcp-server.js`, `hook.js`) — zero `node_modules` needed at runtime, which is what makes the plugin channel work without `npm install` and keeps hook cold start minimal (POC: Node spawn ~55 ms + dir check ~0.05 ms ✅ — inside the 100 ms budget).
- **Zero runtime dependencies is the target**; permitted exceptions are compile-time-bundled pure-JS libs (`zod`, `ulid`, `@modelcontextprotocol/sdk`). **No native modules, ever** (ADR-007). No `chokidar` (native `fs.watch` + rescan suffices — see §4.2 and [chokidar's own v4 rationale](https://github.com/paulmillr/chokidar)).
- `#!/usr/bin/env node` banner on `cli.js`; `"bin": { "cic": "dist/cli.js" }`; `"files": ["dist", "plugin", ".claude-plugin", "schemas", "README.md", "LICENSE"]`; `"engines": { "node": ">=20" }`.
- `.gitattributes`: `* text=auto eol=lf` (prevents CRLF-poisoned snapshots on Windows CI).

---

## 3. Distribution & install lifecycle (end-to-end)

> **Amends DESIGN.md ADR-011**: install scope remains machine-wide/user-scope; the *mechanism* changes to plugin-first for the reasons in §1.2.

### 3.1 Primary channel — Claude Code plugin

```bash
claude plugin marketplace add <org>/claude-inter-comm
claude plugin install claude-inter-comm@claude-inter-comm
```

(Long-term: one command via the community marketplace — submit to [anthropics/claude-plugins-community](https://github.com/anthropics/claude-plugins-community) once validated.)

What the plugin bundles ([plugins reference](https://code.claude.com/docs/en/plugins-reference)):

| Component | Mechanism | Key detail |
|---|---|---|
| MCP server | `plugin/.mcp.json` → `{"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.js"]}` | `${CLAUDE_PLUGIN_ROOT}` changes on every update — **never persist state there** |
| Hooks | `plugin/hooks/hooks.json`, exec-form `node ${CLAUDE_PLUGIN_ROOT}/dist/hook.js <event>` | Plugin hooks **merge with user hooks at runtime, dedupe by command string, and disappear on disable/uninstall** — no settings.json editing, which retires DESIGN.md risk A8 for this channel |
| Skill | `plugin/skills/intercomm/SKILL.md` | Namespaced `/claude-inter-comm:…`; skills auto-trigger on description |
| First-run bootstrap | `SessionStart` (+ `Setup` for `claude --init-only`/CI) hook: create data dir, write config defaults, check Node version, run self-doctor | **Plugins have no postinstall script** — this hook pattern is the documented substitute |

**Install scope**: `claude plugin install --scope user` (default) → machine-wide for that OS user, per ADR-011.

### 3.2 Data directory decision

**Canonical data dir: `~/.claude/inter-comm/`** (env override `CLAUDE_INTER_COMM_DIR`, resolved once, logged by `doctor`).

Why not `${CLAUDE_PLUGIN_DATA}` (the managed per-plugin dir): the mailbox is a *shared machine-level bus*, and its identity must be stable across install channels (plugin vs npx), plugin renames, and reinstalls — a user reinstalling the plugin must not lose queued mail, and both channels must converge on the same mailbox. We therefore own the lifecycle: our TTL janitor (§4.5) + `cic uninstall --purge` for full removal. `${CLAUDE_PLUGIN_DATA}` is used only for channel-private scratch (e.g., first-run markers).

### 3.3 Secondary channel — npx (npm-native users)

```bash
npx claude-inter-comm@latest install   # note: @latest is mandatory in docs — npx caches stale versions (npm/cli#4108)
```

This path *does* edit `~/.claude/settings.json` (MCP registration + hooks) and must follow the config-surgery contract:

1. Read → **deep-merge only namespaced entries** (our hook entries identified by the `claude-inter-comm` marker in the command string → idempotent re-runs).
2. Timestamped backup `settings.json.bak-<ISO>` beside the file, **before** first write.
3. Write atomically (same-dir temp + rename, §4.1).
4. `cic uninstall` removes **exactly our entries** — never blind-restores the backup (would clobber user edits made since install).
5. Regression fixture: a copy of a real user `settings.json` containing pre-existing custom `Stop` hooks (this dev machine's config) — install → uninstall must round-trip it byte-identically.

### 3.4 Update & release lifecycle

- **Version propagation rule**: one release = one version, synced by the release script across `package.json`, `.claude-plugin/plugin.json`, and `marketplace.json`. **Plugin users only receive updates when `plugin.json` `version` bumps** ([plugin docs](https://code.claude.com/docs/en/plugins-reference)) — the release pipeline hard-fails if versions drift.
- **Built artifacts for the plugin channel**: the marketplace source points at a **`release` branch** containing committed `dist/` (built + committed by the release workflow). Main stays clean of build output; plugin installs never need `npm install`.
- **Release channels**: `stable` (marketplace pinned to release tags) and `latest` (tracks the release branch head) — the [documented two-marketplace-refs pattern](https://code.claude.com/docs/en/plugin-marketplaces#set-up-release-channels). npm mirrors with `latest` / `next` dist-tags.
- **Upgrade safety**: envelope reads are schema-validated with version tolerance (CloudEvents `type` `.v1` suffix); the store never rewrites old messages; config gets a `v` field with forward-migration on read.

### 3.5 Uninstall

| Channel | Command | Effect |
|---|---|---|
| Plugin | `claude plugin uninstall claude-inter-comm` | Hooks/MCP/skill vanish automatically (runtime merge). Data dir untouched (user's mail). |
| npx | `cic uninstall` | Surgical settings removal (§3.3). Data dir untouched. |
| Full purge | `cic uninstall --purge` | Also deletes `~/.claude/inter-comm/` after confirmation. |

### 3.6 First-use UX (README quickstart, revised)

```text
Prerequisite: Node.js ≥ 20 (node --version)
1. claude plugin marketplace add <org>/claude-inter-comm
2. claude plugin install claude-inter-comm@claude-inter-comm
3. Open two sessions, name them (claude -n reviewer), then in one:
   "Send reviewer a summary of this bug and ask it to write a failing test."
```

---

## 4. Cross-platform engineering handbook

Every rule here is backed by the platform research (sources in RESEARCH.md §4 + inline) or a local POC (✅). The `src/platform/` module is the **only** place allowed to contain `process.platform` branches.

### 4.1 Atomic file operations

- **Staging inside the mailbox tree.** `tmp/` lives at `~/.claude/inter-comm/messages/<sid>/tmp/` — same volume as `new/` by construction, so `rename()` is atomic and `EXDEV` is structurally impossible. **Never stage in `os.tmpdir()`** (frequently a different volume; MSIX virtualization can even split C:\ into multiple volumes — real Claude Code bug [#30584](https://github.com/anthropics/claude-code/issues/30584)).
- **Windows retry wrapper (mandatory around every `rename`/`unlink`/`rmdir`)**: retry on `EPERM|EACCES|EBUSY` (antivirus/indexer holding handles — Windows renames honor sharing modes, unlike POSIX), backoff 10 ms → 100 ms, total budget ~5 s. Reference behavior: [graceful-fs polyfills](https://github.com/isaacs/node-graceful-fs/blob/main/polyfills.js); libuv tried and reverted built-in retries ([libuv#2098](https://github.com/libuv/libuv/issues/2098)) — it's app-code responsibility.
- **Durability policy**: goal is atomic *visibility* (IPC), not power-loss durability — write file → `fsync(file)` → rename; **skip directory fsync** (EPERM on Windows anyway, [node#3879](https://github.com/nodejs/node/issues/3879)). Matches maildir practice.
- **Collision-free filenames**: `<ulid>.json` — ULIDs are unique per process+time; writers never contend on names, so `MOVEFILE_REPLACE_EXISTING` semantics never matter in the hot path.
- **OneDrive**: Known Folder Move never redirects `%USERPROFILE%` root ([MS docs](https://learn.microsoft.com/en-us/sharepoint/redirect-known-folders)) — `~/.claude` is safe by default. `doctor` checks the resolved data dir for reparse points and warns.
- **Network homes (SMB/NFS)**: rename atomicity and watching are both degraded — `doctor` detects and warns; the store still functions via rescan polling (§4.2); duplicate-delivery races are tolerated by design (rename loser sees ENOENT → already claimed).

### 4.2 File watching (`wait_for_message`, Phase-2 FileChanged)

- **Native `fs.watch`, non-recursive, on the flat `new/` dir only.** Verified <1 ms event latency on Windows ✅. chokidar not needed: maildir's atomic-rename publication means files appear complete (no `awaitWriteFinish`), and the watched dir is flat (no recursive-Linux caveat).
- **Events are hints, never data**: any event → debounce 50–100 ms → `readdir('new/')` → diff. Never trust `eventType` or `filename` (can be `null`; duplicates happen — [Node caveats](https://nodejs.org/docs/latest-v20.x/api/fs.html#caveats)).
- **Periodic rescan (2–5 s) always runs alongside the watcher** — safety net for missed events and the sole mechanism on network/virtualized FS.
- **Watcher lifecycle**: recreate the watcher if the watched dir is removed/recreated (inode-following on POSIX; on Windows a dead dir kills the watch and an open watcher blocks dir deletion — close watchers before GC removes an inbox). Handle inotify `ENOSPC` (user exhausted `max_user_watches`) by degrading to rescan-only with one log line.
- Use `fsPromises.watch(dir, { signal })` + `AbortSignal` for clean teardown.

### 4.3 Process liveness & identity (session registry validation, locks)

- **Fast path**: `process.kill(pid, 0)` — verified reliable on Windows (libuv double-checks exit code + wait handle) ✅; `ESRCH` = dead, `EPERM` (POSIX) = alive-not-ours.
- **Identity guard** (PID reuse — Windows recycles aggressively, [Raymond Chen](https://devblogs.microsoft.com/oldnewthing/20110107-00/?p=11803)): compare process start time against the registry's `procStart`/`startedAt`:
  - Windows: `powershell.exe -NoProfile Get-CimInstance Win32_Process -Filter "ProcessId=<pid>"` → `CreationDate`. **WMIC is removed in current Windows — never use it** ([removal notice](https://support.microsoft.com/en-us/topic/windows-management-instrumentation-command-line-wmic-removal-from-windows-e9e83c7f-4992-477f-ba1d-96f694b8665d)).
  - Linux: `/proc/<pid>/stat` field 22 (pure fs, no spawn); macOS: `ps -p <pid> -o lstart=`.
  - Tolerance ±2 s (clock/btime drift).
- **Our own presence records use heartbeat mtime, not PID trust**: enrichment registry entries are touched periodically by the hook path; readers treat entries stale after 3–5× the interval. PID+start-time is only the fast-path crash detector. (Rationale: [proper-lockfile's PID-reuse position](https://www.npmjs.com/package/proper-lockfile).)
- Start-time probes spawn PowerShell (~hundreds of ms) → **cache results per (pid, procStart), never probe on the hook hot path** — hooks trust Claude Code's own registry file plus `kill(pid,0)` only.

### 4.4 Paths, names, encodings

- **Home resolution**: `os.homedir()`; document the Git-Bash caveat (`HOME` ≠ `USERPROFILE` — Node uses `USERPROFILE`); `CLAUDE_INTER_COMM_DIR` override is the escape hatch; `doctor` prints the resolved path.
- **Long paths**: Node still lacks the long-path manifest ([node#40641](https://github.com/nodejs/node/issues/40641)) — **treat >260-char paths as unsupported**: maildir tree is 1 level deep, message filenames are `<ulid>.json` (fixed 31 chars), any user-derived directory component is capped at 64 chars (hash overflow).
- **Name canonicalization**: all filesystem keys and in-memory Map keys derived from user input (session names etc.) are canonicalized to lowercase `[a-z0-9._-]` — NTFS/APFS are case-insensitive while JS Maps and ext4 are not; APFS is additionally Unicode-normalization-insensitive. Raw Unicode never reaches a filename; original display names live inside the JSON.
- **Path identity comparisons** (e.g., cwd matching in §5.3.1 resolution): `fs.realpath.native()` + case-insensitive compare on Windows (drive-letter case varies; 8.3 short names like `RUNNER~1` appear on CI).

### 4.5 Temp folders & attachments/blob policy

Answering the "map temp to the OS" question with data — **the OS temp dir is the wrong place for anything that must survive**:

| OS | `os.tmpdir()` target | Cleanup policy |
|---|---|---|
| Windows | `%LOCALAPPDATA%\Temp` | Not auto-cleaned by default; Storage Sense may purge when enabled |
| macOS | per-user `/var/folders/...T/` | **Deleted after 3 days without access** |
| Linux | `/tmp` (often tmpfs) | **Gone at reboot; systemd-tmpfiles ages /tmp at 10 days** |

Policy:

- **Message staging**: inside the mailbox tree (§4.1) — never temp.
- **Attachments** stay what DESIGN.md §5.2 says: *paths to the user's real files* — we never copy them.
- **Blobs (new, small addition)**: when a sender needs to ship generated content larger than the 64 KB inline cap (a long report, a diff), the send tool spools it to `~/.claude/inter-comm/blobs/<ulid>` and attaches that path with `managed: true`. Managed blobs are GC'd with their message (same `retentionDays` janitor); user-path attachments are never touched.
- **`os.tmpdir()` is permitted only for disposable scratch** (e.g., test sandboxes, `npm pack` smoke dirs) where loss at any moment is acceptable.
- **Janitor**: our own TTL sweeper (runs opportunistically from the MCP server, throttled to ≤1/hour via a lock, §4.8) — nothing under `~` is ever cleaned by the OS, so we own it.

### 4.6 Desktop notifications (best-effort side channel)

- **Windows**: spawn **`powershell.exe` (Windows PowerShell 5.1)** with a WinRT toast script using the PowerShell AUMID — works Win10/11, zero install, no admin ([examples](https://github.com/GitHub30/toast-notification-examples)). **Not `pwsh`** (.NET Core dropped WinRT projection). Not BurntToast (requires Install-Module). Not node-notifier (**abandoned**, [Snyk inactive](https://security.snyk.io/package/npm/node-notifier); SnoreToast litter).
- **macOS**: `osascript -e 'display notification …'`; on Sequoia+ it can be **silently dropped (exit 0) if the terminal lacks notification permission** — never treat exit 0 as delivered; prefer `terminal-notifier` when found on PATH, don't require it.
- **Linux**: `notify-send` if present and a session bus exists (`DBUS_SESSION_BUS_ADDRESS`/`DISPLAY`/`WAYLAND_DISPLAY`); `gdbus call` fallback; headless/WSL → skip.
- **Degradation contract**: feature-detect once and cache → spawn `{detached, stdio:'ignore'}` with ~5 s kill-timer → any failure is a silent no-op. **A notification failure must never fail or delay a mailbox write.** Terminal BEL as the final fallback.

### 4.7 Spawning the `claude` CLI (wake path, doctor)

- **Resolution ladder** (cached): ① `~/.local/bin/claude(.exe)` (native installer — verified location ✅) → ② `where claude` / `command -v claude`, **preferring a real `.exe`/binary over `.cmd` shims** → ③ if only an npm `.cmd` shim exists, resolve the real binary inside the npm platform package (`@anthropic-ai/claude-code-<platform>`).
- **Never `spawn('claude.cmd')`** — Node ≥20.12.2 throws `EINVAL` (CVE-2024-27980 hardening); bare `spawn('claude')` gives `ENOENT` on Windows (no PATHEXT resolution). Spawn the **resolved absolute path** with `windowsHide: true`. This is the exact failure class from the Railway CLI incident in this machine's history — treat it as a first-class test case.
- **Never `shell: true` with message content in argv** (injection). Envelope content passes via stdin or a temp-file argument, not shell interpolation.
- Wake turns: `{ detached: true, stdio: ['ignore', 'pipe', 'pipe'] }`, hard timeout, capture JSON output for the audit log.

### 4.8 Advisory locking (janitor/GC only)

- **The hot send/receive path is lock-free by design** — atomic rename claims, unlink races swallow `ENOENT`. Locks exist only to throttle maintenance (GC, migration).
- **Vendor a ~80-line mkdir lock** (don't depend on `proper-lockfile` — frozen since 2021): `mkdir <name>.lock` (atomic incl. network FS) → write `owner.json` (pid, startTime, hostname, ts) → touch mtime every N s → stale at 2N (≥10 s) → stale takeover removes with the §4.1 retry wrapper. Model: [proper-lockfile design](https://github.com/moxystudio/node-proper-lockfile).

---

## 5. Component implementation notes

### 5.1 Module → design mapping

| DESIGN.md component | Entry point | Platform helpers used |
|---|---|---|
| C1 Store | `src/store` | retryFs, mkdir-lock (GC), canonical names |
| C2 Directory | `src/directory` | presence/PID checks, realpath compare, mtime cache |
| C3 MCP server | `dist/mcp-server.js` | watcher (wait_for_message), notify, spawnClaude (wake) |
| C4 Hooks | `dist/hook.js <event>` | fast-path dir check (POC: ~0.05 ms ✅), retryFs |
| C5 CLI + skill | `dist/cli.js`, `plugin/skills` | all of §4 via doctor |

### 5.2 Hook wiring specifics

- **Exec form only**: `{"type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.js", "stop"]}` — no shell scripts, no shebangs, identical on all OSes (hooks otherwise run under Git Bash *or PowerShell* on Windows depending on what's installed — a portability trap we refuse to enter).
- **Exit-code contract** (from hooks reference): exit 0 = stdout JSON parsed; exit 2 = blocking, stdout ignored, *stderr* shown to Claude; **exit 1 does not block**. Our handlers: always exit 0 with JSON (`additionalContext` / `decision`), reserve exit 2 for nothing (we never hard-block), and **any internal error → exit 0 with empty output + one stderr line** (a broken mailbox must never break the user's session).
- **Latency budget** re-validated: Node spawn ~55 ms + no-mail check ~0.05 ms ✅ → total ≈ 60 ms, under the 100 ms budget with margin. CI perf test asserts < 150 ms p95 on all three OS runners.

### 5.3 MCP server specifics

- Official `@modelcontextprotocol/sdk`, stdio transport. **stdout is sacred** (JSON-RPC framing): all logging goes to stderr; a single stray `console.log` breaks the server — enforced by a lint rule + the packed-tarball smoke test (§6 layer 3c).
- Tool errors return `{ isError: true, content }` — never throw across the transport; structured error payloads carry resolution candidates (DESIGN §5.3.1).
- Server `instructions` + tool descriptions written for deferred tool search discoverability.

---

## 6. Testing strategy (automated-first)

Test pyramid (tooling researched and chosen; full citations in the research trail):

| Layer | Scope | Tools | When |
|---|---|---|---|
| **1. Unit** (~60% of tests) | Envelope encode/decode, resolution, canonicalization, hook decision functions (pure — parse stdin → decide → serialize) | **vitest** (ESM-native, file snapshots) | Every PR, 3 OS × Node 20/22 |
| **2. Property-based** | Envelope round-trip for arbitrary payloads (unicode/newlines/size); **model-based maildir invariants** ("no message lost or double-claimed under any interleaving") via `fc.commands`; async races via `fc.scheduler` | **fast-check** | Every PR (bounded), nightly (high `numRuns`) |
| **3a. Integration — MCP** | Real MCP `Client` ↔ server via **`InMemoryTransport.createLinkedPair()`**; assert tool results incl. `isError` paths; **schema snapshot** of every tool's inputSchema (drift = visible diff) | official SDK + vitest | Every PR |
| **3b. Integration — hooks** | Spawn `dist/hook.js` with committed **stdin JSON fixtures** (captured from live sessions via a logger-hook); assert exit code + stdout JSON against zod schemas of each event's output contract | execa + fixture corpus | Every PR, 3 OS |
| **3c. Integration — packaged artifact** | `npm pack` → install to temp → CLI smoke + **MCP Inspector `--cli`** (`tools/list`, one `tools/call`) against the packed stdio server — catches the #1 MCP shipping bug (works from src, broken packaged: shebang/bin/stdout pollution) | `@modelcontextprotocol/inspector` | Every PR (ubuntu), matrix on main |
| **4. Cross-process concurrency** | N real Node processes hammer one mailbox (send/claim/ack); assert totals, no double-claims, no torn reads — validates per-OS rename atomicity (per-OS POC already green on NTFS ✅) | child_process orchestrator (the Phase-0 S6 harness, productionized) | Every PR ubuntu; matrix on main/nightly |
| **5. E2E — real Claude** | 2–3 scenarios: `claude -p --bare --mcp-config … --plugin-dir …` → "send to agent-b, read back, reply"; hook-firing scenario; assert **filesystem effects + `total_cost_usd` ceiling**, never prose. Haiku, `--max-turns 6`, strict timeout | real CLI + `ANTHROPIC_API_KEY` (dedicated key, hard spend cap) | main + nightly + `workflow_dispatch` — **never on fork PRs** |
| **5b. E2E — stubbed model** | Same plumbing, `ANTHROPIC_BASE_URL` → local stub replaying canned tool-use turns: real CLI ↔ MCP ↔ hooks, zero tokens, deterministic | local HTTP stub | Every PR |
| **6. Release checklist** | Manual: plugin install from marketplace on Win + mac, live two-session round-trip, `claude --debug` hook visibility, update-path check | `docs/RELEASE_CHECKLIST.md` | Each release |

Cross-cutting rules:

- `--bare` mode for all e2e (skips user hooks/plugins/MCP auto-discovery → hermetic; auth via env).
- Windows CI discipline: `shell: bash` default, `path.join` everywhere, `fs.rm(…, { maxRetries })` in cleanup, LF-forced checkout.
- Timing tests use fake timers or `vi.waitFor` — never fixed sleeps; cross-process suite gets `retry: 1` in CI only, with flakes tracked as issues.
- Fixtures are a **contract corpus**: re-captured after each Claude Code minor (hook input fields evolve); a nightly canary job runs layer 3b against the latest Claude Code to detect upstream drift before users do.

## 7. CI/CD pipeline

```mermaid
flowchart LR
    subgraph PR["PR checks (no secrets, fork-safe)"]
        lint["lint + typecheck"] --> unit["unit + property + integration<br>3 OS × Node 20/22"]
        unit --> pack["npm pack → Inspector CLI smoke"]
        unit --> conc["cross-process concurrency (ubuntu)"]
        pack --> sec["CodeQL · dependency-review · osv-scanner"]
        unit --> stub["e2e (stubbed model)"]
    end
    PR --> main["main: full matrix + gated real-model e2e"]
    main --> nightly["nightly: high-run PBT + claude-latest canary"]
    main --> relPR["changesets 'Version Packages' PR<br>(syncs package.json + plugin.json + marketplace.json)"]
    relPR --> pub["publish: npm trusted publishing (OIDC)<br>provenance auto-attested · GitHub Release<br>build → commit dist/ to release branch (plugin channel)"]
```

- **Release automation**: **changesets** (intent-file based, human-gated release PR — the 2026 default for deliberate OSS releases) + `changesets/action`. The version-sync step (§3.4) runs in the release PR so a drifted `plugin.json` can never ship.
- **npm publish**: **trusted publishing via GitHub OIDC** — no NPM_TOKEN secret, provenance attestations automatic (requires npm ≥11.5.1, `permissions: id-token: write`, cloud runner). ≈ SLSA Build L2.
- **Security gates**: CodeQL (js-ts) on PR+schedule; `actions/dependency-review-action` on PRs; scheduled osv-scanner; `npm audit --omit=dev` as cheap PR gate; **all third-party actions pinned to commit SHAs** (Renovate keeps them fresh); top-level `permissions: contents: read` with per-job escalation only in release.
- **Fork-PR policy**: secretful jobs guard on `github.event.pull_request.head.repo.full_name == github.repository`; no `pull_request_target` + PR-code checkout, ever. Real-model e2e is advisory (main/nightly), not a merge gate — the merge gate stays hermetic.

## 8. Security hardening (implementation-level, extends DESIGN §7)

1. **Supply chain**: zero runtime deps (bundled, audited at build time); provenance on every npm release; `files` allowlist; OpenSSF Scorecard tracked; 2FA + granular tokens for any manual npm ops.
2. **Input validation at every boundary**: envelopes zod-validated on read (malformed → quarantine dir + stderr line, never crash a hook); **message IDs must match the ULID regex before being used in any path** (kills `../` traversal via crafted filenames); `to` resolution output is always a validated sessionId, never a caller-supplied path fragment.
3. **No shell interpolation anywhere**: exec-form spawns with argv arrays only; message content never touches a command line (§4.7).
4. **stdout discipline** in the MCP server (§5.3) — a compromised-looking protocol stream is also an availability bug.
5. **Notification content**: toast bodies are truncated + stripped of control chars (they pass through PowerShell/AppleScript string contexts — use argument passing, not script interpolation; the PS toast script reads the message from an env var).
6. **Wake profile enforcement** (ADR-014): `--allowedTools` list built from config by code, not by the model; audit-logged.
7. **SECURITY.md**: same-OS-user trust boundary statement, coordinated disclosure contact, no-telemetry statement.

## 9. Deltas vs DESIGN.md (to fold back)

| # | Delta | Action |
|---|---|---|
| D1 | **ADR-011 amended**: plugin marketplace is the primary channel; `npx` secondary (native-installer users have no Node/npx) | DESIGN.md ADR-011 + §5.8 annotated |
| D2 | **Risk A8 retired for the plugin channel** (plugin hooks merge at runtime; settings surgery only on the npx path) | Assumption table note |
| D3 | Node ≥ 20 elevated from build detail to **product prerequisite** with doctor/hook enforcement | §1.2 |
| D4 | **Blobs dir** added for >64 KB generated payloads (`managed: true` attachments, GC'd with messages) | §4.5; DESIGN §5.2 note |
| D5 | Hook latency budget **validated by measurement** (≈60 ms on Windows) ✅ | Closes DESIGN risk A7 |
| D6 | Maildir atomicity **validated on NTFS** (200 msgs, 4 writers, 0 loss/corruption) ✅; `fs.watch` <1 ms ✅ — Phase-0 spike S6 is effectively pre-passed, keep for macOS/Linux + EPERM-injection | RESEARCH §4 updated |
| D7 | New Phase-0 spike **S8**: plugin-channel end-to-end on Windows (marketplace add → install → hooks fire → MCP reachable → uninstall clean), incl. `${CLAUDE_PLUGIN_DATA}`/cache-path behavior on update | DESIGN §9 Phase 0 |

## 10. Open questions before Phase 1

1. Marketplace hosting org + final name (blocks `<org>` placeholders here).
2. S8 (plugin e2e on Windows) and S7 (session-ID lifecycle) are now the two highest-risk spikes — run first.
3. Whether `Setup`-event bootstrap covers `claude -p`-only users (no interactive session ever starts) — verify in S8.
4. Windows toast AUMID behavior on Windows 12 preview builds — low priority, degrade path exists.

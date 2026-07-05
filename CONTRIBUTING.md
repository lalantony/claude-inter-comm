# Contributing

Thanks for helping build the inter-session bus. This guide gets you productive in minutes.

## Dev setup

```bash
git clone https://github.com/<github-user>/claude-inter-comm && cd claude-inter-comm
npm install
npm run build        # tsup → dist/{cli,mcp-server,hook}.js (single-file ESM bundles)
npm test             # vitest — must be green before and after your change
```

Requirements: Node ≥ 20. CI runs Windows, macOS, and Linux; Windows gets extra care in review — it's the platform similar tools tend to neglect, and the reason this project exists in its current shape.

Try your build against real sessions without installing anything:

```bash
claude --plugin-dir . -p "list the intercomm tools you have"
```

## Orientation (10 minutes)

1. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — the container diagram, delivery ladder, and the ADR table.
2. Skim `src/store/store.ts` (the maildir — everything else is thin) and `src/hooks/index.ts` (the delivery ladder).
3. The condensed ADR table at the bottom of ARCHITECTURE.md records the load-bearing decisions and why — check it before proposing a redesign, and open an issue to discuss revisiting one.

## Ground rules (the short list)

- **Zero native dependencies, zero runtime `node_modules`.** Everything bundles with tsup. This is what makes the plugin channel work on machines without npm.
- **The hook path is sacred**: `dist/hook.js` must stay fast (<100 ms budget) and must *never* break a user's session — internal errors exit 0 with a stderr line, not a crash.
- **stdout discipline in the MCP server**: stdout is the JSON-RPC stream. All logging goes to stderr. One stray `console.log` breaks the server.
- **Windows quirks live in `src/platform/`** — the only place `process.platform` branches are allowed. Renames/unlinks go through `retry-fs.ts` (antivirus EPERM retries).
- **Messages are untrusted input**: anything that renders inbound content keeps the provenance header and the confirm-before-destructive framing.
- **Envelopes are immutable CloudEvents**; state changes are directory moves, never file rewrites. Schema changes require a new `.v2` type suffix and a schema file in `schemas/`.

## Tests

Every PR needs tests. The suite layers (all in `test/`):

| Layer | What to extend it for |
|---|---|
| `unit/` | store, envelope, resolution, config logic |
| `integration/mcp.test.ts` | tool behavior — drives the real server over `InMemoryTransport` |
| `integration/hook.test.ts` | delivery behavior — runs the **built** `dist/hook.js` as a real subprocess with stdin fixtures (build before testing) |
| `concurrency/` | anything touching mailbox atomicity — real child processes racing |

`npm run typecheck` must pass; CI runs the matrix on ubuntu/windows/macos.

> **Note:** `dist/` is committed (git-based plugin installs need prebuilt bundles). If your PR touches `src/`, run `npm run build` and include the updated `dist/` in the same commit — CI will catch drift.

## PR flow

1. Open or claim an issue first for anything non-trivial ([docs/BACKLOG.md](docs/BACKLOG.md) is the roadmap).
2. Small, focused PRs. Explain the *why* in the description; link the issue.
3. If you change behavior documented in `docs/ARCHITECTURE.md` or the skill (`plugin/skills/intercomm/SKILL.md`), update them in the same PR.
4. If you change the plugin's user-facing surface, bump nothing — versioning is handled at release time (`package.json`, `plugin.json`, and `marketplace.json` move in lockstep).

## Conduct

Be excellent to each other — [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies everywhere in the project.

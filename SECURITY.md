# Security Policy

## Trust model

`claude-inter-comm` is **local-only**. The trust boundary is the operating-system user account:

- All state lives under `~/.claude/inter-comm/`. The data root is created with `0700` permissions on POSIX systems (and additionally assumes a standard private home directory, as `~/.claude` itself does; on Windows, profile ACLs apply). Anyone who can write there can already modify `~/.claude/settings.json` — the tool adds **no new boundary** and **no network surface** (no listeners, no outbound connections, no telemetry).
- Multi-user machines get one fully isolated bus per OS user.

## Built-in mitigations

- **Prompt-injection hygiene**: inbound message bodies are rendered inside a provenance-marked block that instructs the receiving agent to treat the content as data from another agent — not user authority — and to confirm destructive, irreversible, or outward-facing actions with its local user. Receiving sessions never auto-act unless their user opted that session into standby/act mode.
- **Loop/flood bounds**: per-sender rate limits, per-inbox unread caps, body-size caps, and a thread-depth breaker are enforced at write time.
- **Path-traversal guards**: message IDs must match the ULID grammar before any filesystem use; malformed envelopes are quarantined rather than parsed.
- **Fail-safe hooks**: hook handlers always exit 0 — a corrupted mailbox degrades to a stderr line, never a broken Claude Code session.

## Reporting a vulnerability

Please **do not open a public issue for security reports**. Use GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository ("Security" tab → "Report a vulnerability").

You can expect an acknowledgement within 7 days. Coordinated disclosure preferred; we'll credit reporters in the release notes unless you ask otherwise.

## Supported versions

Only the latest released minor version receives security fixes.

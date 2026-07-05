/**
 * cic — the human CLI escape hatch (sessions/send/inbox/status/doctor/gc) plus
 * the SECONDARY install channel for npm-native users. The primary channel is
 * the Claude Code plugin (see README): plugin hooks merge at runtime and need
 * no settings.json edits. This installer exists for users who prefer npx, and
 * follows the config-surgery contract: timestamped backup, marker-based
 * idempotent merge, and an uninstall that removes exactly our entries (never
 * a blind backup restore, which would clobber edits made since install).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { listSessions } from '../directory/directory.js';
import { sendMessage, senderIdentity } from '../core/send.js';
import { claimUnread, gc, getMessageStatus } from '../store/store.js';
import { dataDir, claudeHome, nativeSessionsDir } from '../platform/paths.js';
import { loadConfig } from '../core/config.js';

const HOOK_MARKER = 'claude-inter-comm';
const distDir = path.dirname(fileURLToPath(import.meta.url));

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function print(o: unknown): void {
  console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2));
}

function hookCommand(event: string): string {
  // The trailing marker identifies our entries for idempotent merge/uninstall.
  // It rides as a shell comment (bash) or an extra argv element (cmd.exe) —
  // either way the hook binary ignores everything after the event name.
  return `node "${path.join(distDir, 'hook.js')}" ${event} #${HOOK_MARKER}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HOOK_EVENTS: Record<string, string> = {
  SessionStart: 'sessionstart',
  UserPromptSubmit: 'userpromptsubmit',
  Stop: 'stop',
  SessionEnd: 'sessionend',
};

function cmdSessions(): void {
  const rows = listSessions().map((s) => ({
    sessionId: s.sessionId,
    name: s.name ?? '',
    cwd: s.cwd,
    status: s.live ? s.status : 'offline',
  }));
  print(rows.length ? rows : 'No sessions found.');
}

function cmdSend(): void {
  const to = arg('--to');
  const subject = arg('--subject') ?? '(no subject)';
  const body = arg('--body');
  const intent = arg('--intent') ?? 'fyi';
  const usage =
    'Usage: cic send --to <name|sessionId|repo> --body "..." [--subject "..."] [--intent fyi|act|ask] [--from <sessionId>]';
  if (!to || !body || !['fyi', 'act', 'ask'].includes(intent)) {
    print(usage);
    process.exitCode = 2;
    return;
  }
  // Sends without --from use a fixed nil-style pseudo-identity: the message
  // delivers normally, but replies/acks route to a mailbox no live session
  // reads (inspect with `cic inbox --session 00000000-...`). Human CLI sends
  // are effectively fire-and-forget unless --from names a real session.
  const fromSid = arg('--from') ?? process.env['CLAUDE_CODE_SESSION_ID'] ?? '00000000-0000-4000-8000-000000000000';
  if (!UUID_RE.test(fromSid)) {
    print(`--from must be a session UUID. ${usage}`);
    process.exitCode = 2;
    return;
  }
  try {
    const result = sendMessage(senderIdentity(fromSid), { to, subject, body, intent: intent as 'fyi' | 'act' | 'ask' });
    print(result);
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    print(`Send failed: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

function cmdInbox(): void {
  const sid = arg('--session') ?? process.env['CLAUDE_CODE_SESSION_ID'];
  if (!sid || !UUID_RE.test(sid)) {
    print('Usage: cic inbox --session <sessionId (UUID)>');
    process.exitCode = 2;
    return;
  }
  const claimed = claimUnread(sid);
  print(claimed.envelopes.length ? claimed.envelopes : 'Inbox empty.');
}

function cmdStatus(): void {
  const id = arg('--id');
  if (!id) {
    print('Usage: cic status --id <messageId>');
    process.exitCode = 2;
    return;
  }
  print(getMessageStatus(id));
}

function findClaude(): string | null {
  // Resolution ladder (IMPLEMENTATION §4.7): native install first, then PATH — prefer real executables over .cmd shims.
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const native = path.join(os.homedir(), '.local', 'bin', exe);
  if (fs.existsSync(native)) return native;
  try {
    const [bin, args]: [string, string[]] =
      process.platform === 'win32' ? ['where', ['claude']] : ['sh', ['-c', 'command -v claude']];
    const out = execFileSync(bin, args, { encoding: 'utf8' }).trim().split(/\r?\n/);
    const real = out.find((l) => !l.toLowerCase().endsWith('.cmd') && !l.toLowerCase().endsWith('.ps1'));
    return real ?? null;
  } catch {
    return null;
  }
}

function cmdDoctor(): void {
  const checks: Array<[string, boolean, string]> = [];
  const major = Number(process.version.slice(1).split('.')[0]);
  checks.push(['Node.js >= 20', major >= 20, process.version]);
  const claude = findClaude();
  checks.push(['claude CLI found', !!claude, claude ?? 'not found (native install expected at ~/.local/bin)']);
  checks.push(['native session registry readable', fs.existsSync(nativeSessionsDir()), nativeSessionsDir()]);
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    const probe = path.join(dataDir(), '.doctor-probe');
    fs.writeFileSync(probe, '1');
    fs.renameSync(probe, probe + '.renamed');
    fs.unlinkSync(probe + '.renamed');
    checks.push(['data dir writable + rename works', true, dataDir()]);
  } catch (err) {
    checks.push(['data dir writable + rename works', false, (err as Error).message]);
  }
  const settings = path.join(claudeHome(), 'settings.json');
  let hooksInstalled = false;
  try {
    hooksInstalled = fs.readFileSync(settings, 'utf8').includes(HOOK_MARKER);
  } catch { /* absent */ }
  loadConfig();

  for (const [name, okc, detail] of checks) console.log(`${okc ? '✅' : '❌'} ${name} — ${detail}`);
  // Informational (not pass/fail): we can't see plugin-managed hooks from here.
  console.log(
    hooksInstalled
      ? 'ℹ️ hooks: wired via settings.json (npx channel)'
      : 'ℹ️ hooks: not in settings.json — expected when installed as a plugin (plugin hooks are managed by Claude Code)',
  );
  console.log('\nLive sessions visible:');
  cmdSessions();
  if (checks.some(([, okc]) => !okc)) process.exitCode = 1;
}

interface HookEntry { type: string; command: string }
interface SettingsShape { hooks?: Record<string, Array<{ matcher?: string; hooks: HookEntry[] }>>; [k: string]: unknown }

function cmdInstall(): void {
  const settingsPath = path.join(claudeHome(), 'settings.json');
  let settings: SettingsShape = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as SettingsShape;
    } catch (err) {
      console.error(`Cannot parse ${settingsPath} (${(err as Error).message}) — fix it and re-run. Nothing was changed.`);
      process.exitCode = 1;
      return;
    }
    const backup = `${settingsPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(settingsPath, backup);
    console.log(`Backup: ${backup}`);
  }
  settings.hooks = settings.hooks ?? {};
  for (const [event, sub] of Object.entries(HOOK_EVENTS)) {
    const groups = (settings.hooks[event] = settings.hooks[event] ?? []);
    const already = groups.some((g) => g.hooks?.some((h) => h.command?.includes(HOOK_MARKER)));
    if (!already) groups.push({ hooks: [{ type: 'command', command: hookCommand(sub) }] });
  }
  const tmp = settingsPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, settingsPath);
  console.log('Hooks merged into ~/.claude/settings.json');

  const claude = findClaude();
  if (claude) {
    const mcpJson = JSON.stringify({ command: 'node', args: [path.join(distDir, 'mcp-server.js')] });
    try {
      execFileSync(claude, ['mcp', 'add-json', 'intercomm', mcpJson, '--scope', 'user'], { stdio: 'inherit' });
    } catch {
      console.error('claude mcp add-json failed — register manually:');
      console.error(`  claude mcp add-json intercomm '${mcpJson}' --scope user`);
    }
  } else {
    console.error('claude CLI not found — register the MCP server manually (see README).');
  }

  const skillSrc = path.resolve(distDir, '..', 'plugin', 'skills', 'intercomm');
  const skillDst = path.join(claudeHome(), 'skills', 'intercomm');
  if (fs.existsSync(skillSrc)) {
    fs.mkdirSync(skillDst, { recursive: true });
    fs.cpSync(skillSrc, skillDst, { recursive: true });
    console.log(`Skill installed: ${skillDst}`);
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  console.log('\nInstall complete. Restart sessions (or open new ones) to pick up hooks. Run: cic doctor');
}

function cmdUninstall(): void {
  const settingsPath = path.join(claudeHome(), 'settings.json');
  if (fs.existsSync(settingsPath)) {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as SettingsShape;
    if (settings.hooks) {
      for (const event of Object.keys(settings.hooks)) {
        const groups = settings.hooks[event];
        if (!groups) continue;
        settings.hooks[event] = groups
          .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !h.command?.includes(HOOK_MARKER)) }))
          .filter((g) => g.hooks.length > 0);
        if (settings.hooks[event]?.length === 0) delete settings.hooks[event];
      }
    }
    const tmp = settingsPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, settingsPath);
    console.log('Removed our hooks from settings.json (only ours — surgical).');
  }
  const claude = findClaude();
  if (claude) {
    try { execFileSync(claude, ['mcp', 'remove', 'intercomm', '--scope', 'user'], { stdio: 'inherit' }); } catch { /* not registered */ }
  }
  const skillDst = path.join(claudeHome(), 'skills', 'intercomm');
  if (fs.existsSync(skillDst)) fs.rmSync(skillDst, { recursive: true, force: true });
  if (process.argv.includes('--purge')) {
    fs.rmSync(dataDir(), { recursive: true, force: true });
    console.log(`Purged ${dataDir()}`);
  } else {
    console.log(`Mailbox kept at ${dataDir()} (use --purge to delete).`);
  }
}

const cmd = process.argv[2];
switch (cmd) {
  case 'sessions': cmdSessions(); break;
  case 'send': cmdSend(); break;
  case 'inbox': cmdInbox(); break;
  case 'status': cmdStatus(); break;
  case 'doctor': cmdDoctor(); break;
  case 'install': cmdInstall(); break;
  case 'uninstall': cmdUninstall(); break;
  case 'gc': print({ removed: gc() }); break;
  default:
    print(
      [
        'claude-inter-comm (cic) — message bus between Claude Code sessions',
        '',
        'Commands:',
        '  sessions              list sessions on this machine',
        '  send --to X --body Y  send a message (CLI escape hatch)',
        '  inbox --session <id>  read an inbox',
        '  status --id <msgId>   delivery state of a sent message',
        '  doctor                verify installation & environment',
        '  install | uninstall   npx-channel install (plugin install is the primary channel)',
        '  gc                    run the retention janitor',
      ].join('\n'),
    );
}

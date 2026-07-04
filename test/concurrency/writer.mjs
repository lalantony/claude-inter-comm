// Cross-process concurrency worker: hammers one inbox with real envelope sends.
// argv: <dataDir> <writerId> <count> <toSid>
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const [dataDir, writerId, countStr, toSid] = process.argv.slice(2);
const count = Number(countStr);
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function ulid(ms) {
  let t = '';
  for (let i = 9; i >= 0; i--) { t = ENC[ms % 32] + t; ms = Math.floor(ms / 32); }
  const r = randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += ENC[r[i] % 32];
  return t + s;
}

const base = path.join(dataDir, 'messages', toSid);
for (const d of ['tmp', 'new', 'cur', 'done']) fs.mkdirSync(path.join(base, d), { recursive: true });

for (let i = 0; i < count; i++) {
  const id = ulid(Date.now());
  const env = {
    specversion: '1.0',
    id,
    source: `claude-code://session/aaaaaaa${writerId}-0000-4000-8000-000000000000`,
    type: 'org.claude-inter-comm.message.v1',
    subject: `w${writerId}-${i}`,
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    to: `claude-code://session/${toSid}`,
    intent: 'fyi',
    replyto: null,
    expectsreply: false,
    threaddepth: 0,
    data: { from: { sessionId: `aaaaaaa${writerId}-0000-4000-8000-000000000000` }, body: 'x'.repeat(1024) + `|w${writerId}|${i}` },
  };
  const tmp = path.join(base, 'tmp', `${id}.json.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(env));
  fs.renameSync(tmp, path.join(base, 'new', `${id}.json`));
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resetConfigCache } from '../../src/core/config.js';

/** Point the bus at a throwaway data dir for the duration of a test. */
export function tempBus(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-test-'));
  process.env['CLAUDE_INTER_COMM_DIR'] = dir;
  resetConfigCache();
  return {
    dir,
    cleanup: () => {
      delete process.env['CLAUDE_INTER_COMM_DIR'];
      resetConfigCache();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        /* Windows handle stragglers */
      }
    },
  };
}

export const SID_A = '11111111-1111-4111-8111-111111111111';
export const SID_B = '22222222-2222-4222-8222-222222222222';

import fs from 'node:fs';

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);
const MAX_BUDGET_MS = 5000;

function sleep(ms: number): void {
  // Synchronous backoff keeps the hook fast path simple; budgets are tiny.
  // Trade-off accepted for the MCP server too: a pathological antivirus stall
  // can block its event loop for up to the retry budget — rare, and preferable
  // to duplicating every store operation in sync and async flavors.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Windows: antivirus/indexers transiently hold handles on fresh files, making
 * rename/unlink fail with EPERM/EACCES/EBUSY (renames honor sharing modes,
 * unlike POSIX). Retry with backoff, per graceful-fs practice (IMPLEMENTATION §4.1).
 */
function withRetrySync<T>(op: () => T): T {
  const start = Date.now();
  let delay = 10;
  for (;;) {
    try {
      return op();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!RETRYABLE.has(code) || Date.now() - start > MAX_BUDGET_MS) throw err;
      sleep(delay);
      delay = Math.min(delay * 2, 100);
    }
  }
}

export function renameSync(from: string, to: string): void {
  withRetrySync(() => fs.renameSync(from, to));
}

export function unlinkSync(file: string): void {
  withRetrySync(() => fs.unlinkSync(file));
}

/** Atomic-visibility write: same-dir temp + rename (never across volumes). */
export function writeFileAtomicSync(finalPath: string, content: string, tmpDir: string): void {
  const tmpName = `${finalPath.split(/[\\/]/).pop()}.${process.pid}.${Date.now()}.tmp`;
  const tmpPath = `${tmpDir}/${tmpName}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, finalPath);
}

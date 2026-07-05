/**
 * PID liveness. Note this answers "is *some* process alive at this pid" —
 * PIDs get recycled (aggressively on Windows), so a stale registry entry can
 * match an unrelated process. Acceptable for discovery (worst case a dead
 * session shows as live until its registry file is superseded); anything
 * stronger would need process start-time comparison.
 */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM on POSIX = alive but not ours — still alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

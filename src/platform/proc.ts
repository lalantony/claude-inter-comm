/** PID liveness (verified reliable on Windows — IMPLEMENTATION §4.3). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM on POSIX = alive but not ours — still alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Turns a wait in seconds into "Try again in N minutes." (AC-L2a).
 * N is rounded up to whole minutes and is at least 1. A value that isn't
 * finite or is under 1 counts as 1 minute.
 */
export function formatRetryAfter(seconds: number): string {
  const minutes = Number.isFinite(seconds) && seconds >= 1 ? Math.ceil(seconds / 60) : 1;
  return `Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

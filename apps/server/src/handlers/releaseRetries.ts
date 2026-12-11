import type { RoomTimers } from "../lib/roomTimers.js";

// Wait before each retry of a failed release write. A failed write leaves the user seated.
const RELEASE_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

export interface ReleaseRetry {
  roomCode: string;
  // A retry with the same key replaces the one waiting.
  key: string;
  attempt: number;
}

/**
 * Schedules the next try of a failed release. Returns its delay, or null when none is left.
 * In-process, because the socket whose release failed is on this instance. A room destroy
 * clears its retries here; elsewhere a retry finds no room.
 */
export function scheduleReleaseRetry(
  timers: RoomTimers,
  retry: ReleaseRetry,
  run: () => void,
): number | null {
  const delayMs = RELEASE_RETRY_DELAYS_MS[retry.attempt];
  if (delayMs === undefined) {
    return null;
  }
  timers.set(retry.roomCode, retry.key, delayMs, run);
  return delayMs;
}

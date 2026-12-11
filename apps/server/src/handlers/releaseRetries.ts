import { roomManager } from "../models/RoomManager.js";

// Wait before each retry of a failed release write. A failed write leaves the user seated.
const RELEASE_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

export interface ReleaseRetry {
  roomCode: string;
  // A retry with the same key replaces the one waiting.
  key: string;
  attempt: number;
}

// In-process, because the socket whose release failed is on this instance.
const retryTimers = new Map<string, { roomCode: string; timer: NodeJS.Timeout }>();

/** Schedules the next try of a failed release. Returns its delay, or null when none is left. */
export function scheduleReleaseRetry(retry: ReleaseRetry, run: () => void): number | null {
  const delayMs = RELEASE_RETRY_DELAYS_MS[retry.attempt];
  if (delayMs === undefined) {
    return null;
  }
  clearReleaseRetry(retry.key);
  const timer = setTimeout(() => {
    retryTimers.delete(retry.key);
    run();
  }, delayMs);
  timer.unref();
  retryTimers.set(retry.key, { roomCode: retry.roomCode, timer });
  return delayMs;
}

function clearReleaseRetry(key: string): void {
  const entry = retryTimers.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  retryTimers.delete(key);
}

function clearRoomReleaseRetries(roomCode: string): void {
  for (const [key, entry] of retryTimers) {
    if (entry.roomCode === roomCode) clearReleaseRetry(key);
  }
}

// Rooms destroyed on this instance stop their retries. Elsewhere a retry finds no room.
roomManager.onDestroy(clearRoomReleaseRetries);

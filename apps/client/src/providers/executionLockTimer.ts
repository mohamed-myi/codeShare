import type { RoomState } from "@codeshare/shared";

export interface ExecutionLockTimer {
  /** Clears any old timer, then sets one for the active run in the sync. */
  armFromSync(sync: RoomState): void;
  clear(): void;
}

/** Unlocks the run buttons when the server's run claim goes stale and no later event came. */
export function createExecutionLockTimer(onExpire: () => void): ExecutionLockTimer {
  let timer: number | null = null;

  const clear = (): void => {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
  };

  const armFromSync = (sync: RoomState): void => {
    clear();
    const staleInMs = sync.executionStaleInMs;
    if (!sync.executionInProgress || typeof staleInMs !== "number") return;
    if (!Number.isFinite(staleInMs) || staleInMs < 0) return;
    timer = window.setTimeout(() => {
      timer = null;
      onExpire();
    }, staleInMs);
  };

  return { armFromSync, clear };
}

export interface ExecutionLockTimer {
  /** Clears any old timer, then sets one when `staleInMs` is a valid time left. */
  arm(staleInMs: number | undefined): void;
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

  const arm = (staleInMs: number | undefined): void => {
    clear();
    if (typeof staleInMs !== "number" || !Number.isFinite(staleInMs) || staleInMs < 0) return;
    timer = window.setTimeout(() => {
      timer = null;
      onExpire();
    }, staleInMs);
  };

  return { arm, clear };
}

// Outlasts a crashed instance's 15s heartbeat key, which holds the seat until it expires.
export const JOIN_RETRY_LIMIT_MS = 30_000;
export const JOIN_RETRY_DELAY_MS = 2_000;
export const JOIN_RETRY_JITTER_MS = 1_000;

export interface JoinRetry {
  /** Schedules the next join. Returns false once the limit is reached. */
  schedule(): boolean;
  /** Cancels a scheduled join. The next refusal starts a new limit. */
  stop(): void;
}

/** Retries a join that found its seat still held, every 2 to 3 seconds for up to 30. */
export function createJoinRetry(rejoin: () => void): JoinRetry {
  let startedAt: number | null = null;
  let timer: number | undefined;

  const stop = () => {
    window.clearTimeout(timer);
    timer = undefined;
    startedAt = null;
  };

  return {
    schedule: () => {
      const now = Date.now();
      startedAt ??= now;
      const delayMs = JOIN_RETRY_DELAY_MS + Math.floor(Math.random() * JOIN_RETRY_JITTER_MS);
      if (now + delayMs - startedAt > JOIN_RETRY_LIMIT_MS) {
        stop();
        return false;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        rejoin();
      }, delayMs);
      return true;
    },
    stop,
  };
}

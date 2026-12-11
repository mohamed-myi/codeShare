export const CLAIM_RENEW_INTERVAL_MS = 10_000;
const RENEWALS_PER_STALE_WINDOW = 3;

/** How often to renew a claim that goes stale after `staleWindowMs`. */
export function claimRenewIntervalMs(staleWindowMs: number): number {
  return Math.min(CLAIM_RENEW_INTERVAL_MS, Math.floor(staleWindowMs / RENEWALS_PER_STALE_WINDOW));
}

export interface ClaimRenewal {
  /** Cancels the next renewal and waits for one in flight. */
  stop(): Promise<void>;
}

/**
 * Calls `renew` 1 interval after the start and then 1 interval after each renewal resolves,
 * until it resolves false or `stop` is called. `renew` must not reject.
 */
export function startClaimRenewal(intervalMs: number, renew: () => Promise<boolean>): ClaimRenewal {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let isStopped = false;

  const schedule = (): void => {
    timer = setTimeout(() => {
      timer = null;
      inFlight = renew().then((shouldContinue) => {
        inFlight = null;
        if (shouldContinue && !isStopped) schedule();
      });
    }, intervalMs);
  };

  schedule();
  return {
    async stop() {
      isStopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await inFlight;
    },
  };
}

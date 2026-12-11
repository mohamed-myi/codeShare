import type { StatusHistoryBucket } from "@codeshare/shared";

export class HistoryLoadTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`History load took longer than ${timeoutMs}ms`);
    this.name = "HistoryLoadTimeoutError";
  }
}

export interface HistoryCacheOptions {
  load: () => Promise<StatusHistoryBucket[]>;
  fallback: () => StatusHistoryBucket[];
  /** Min time between load attempts. */
  refreshMs: number;
  /** Max wait for one load before serving the fallback. */
  timeoutMs: number;
  onLoadError?: (error: unknown) => void;
}

export interface HistoryCache {
  get(): Promise<StatusHistoryBucket[]>;
}

/**
 * Cache loaded history for one refresh interval and share one load between callers.
 * A new load never starts while the previous one is unsettled.
 */
export function createHistoryCache(options: HistoryCacheOptions): HistoryCache {
  let cached: StatusHistoryBucket[] | null = null;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  // Settles at the load's end or its timeout; cleared only when the load settles.
  let pendingLoad: Promise<void> | null = null;

  async function runLoad(): Promise<void> {
    try {
      cached = await options.load();
    } catch (error) {
      cached = null;
      options.onLoadError?.(error);
    }
  }

  function handleTimeout(): void {
    cached = null;
    options.onLoadError?.(new HistoryLoadTimeoutError(options.timeoutMs));
  }

  function startLoad(): Promise<void> {
    lastAttemptAt = Date.now();
    const settled = runLoad().finally(() => {
      pendingLoad = null;
    });
    return waitAtMost({ promise: settled, timeoutMs: options.timeoutMs, onTimeout: handleTimeout });
  }

  function isDue(): boolean {
    const elapsed = Date.now() - lastAttemptAt;
    // A negative value means the clock stepped back.
    return elapsed >= options.refreshMs || elapsed < 0;
  }

  return {
    async get() {
      if (!pendingLoad && isDue()) {
        pendingLoad = startLoad();
      }
      if (pendingLoad) {
        await pendingLoad;
      }
      return cached ?? options.fallback();
    },
  };
}

interface WaitAtMostOptions {
  promise: Promise<void>;
  timeoutMs: number;
  onTimeout: () => void;
}

function waitAtMost(options: WaitAtMostOptions): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      options.onTimeout();
      resolve();
    }, options.timeoutMs);
    timer.unref();
    void options.promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

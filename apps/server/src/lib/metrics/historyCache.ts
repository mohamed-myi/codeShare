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

/** Cache loaded history for one refresh interval and share one load between callers. */
export function createHistoryCache(options: HistoryCacheOptions): HistoryCache {
  let cached: StatusHistoryBucket[] | null = null;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let attempt: Promise<void> | null = null;

  async function runAttempt(): Promise<void> {
    try {
      cached = await withTimeout(options.load(), options.timeoutMs);
    } catch (error) {
      cached = null;
      options.onLoadError?.(error);
    }
  }

  function isDue(): boolean {
    const elapsed = Date.now() - lastAttemptAt;
    // A negative value means the clock stepped back.
    return elapsed >= options.refreshMs || elapsed < 0;
  }

  return {
    async get() {
      if (!attempt && isDue()) {
        lastAttemptAt = Date.now();
        attempt = runAttempt().finally(() => {
          attempt = null;
        });
      }
      if (attempt) {
        await attempt;
      }
      return cached ?? options.fallback();
    },
  };
}

// A result that arrives after the timeout is dropped.
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new HistoryLoadTimeoutError(timeoutMs)), timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

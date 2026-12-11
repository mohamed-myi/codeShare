import type { FixedWindowLimitOptions, RateLimitCheckResult } from "./reliabilityStore.js";

interface FixedWindow {
  count: number;
  resetAt: number;
}

interface BucketWindows {
  keys: Map<string, FixedWindow>;
  /** Shared counter for new keys that arrive while the bucket is full. */
  overflow?: FixedWindow;
  /** No window in keys expires before this, so a scan before it finds nothing. */
  nextExpiryAt: number;
}

interface WarnLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface FixedWindowTableOptions {
  /** Windows kept per bucket; new keys past this share one overflow counter. */
  maxWindowsPerBucket?: number;
  /** Expired windows are removed after this many new keys. */
  sweepEveryInserts?: number;
  logger?: WarnLogger;
}

/** The shared overflow counter allows this many times the per-client limit. */
export const OVERFLOW_LIMIT_MULTIPLIER = 50;

const ALLOWED: RateLimitCheckResult = { allowed: true, retryAfterSeconds: 0 };

function isLive(window: FixedWindow | undefined, now: number): window is FixedWindow {
  return window !== undefined && window.resetAt > now;
}

function advanceWindow(
  window: FixedWindow | undefined,
  options: Pick<FixedWindowLimitOptions, "limit" | "windowMs">,
  now: number,
): { window: FixedWindow; result: RateLimitCheckResult } {
  if (!isLive(window, now)) {
    return { window: { count: 1, resetAt: now + options.windowMs }, result: ALLOWED };
  }

  if (window.count >= options.limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((window.resetAt - now) / 1000));
    return { window, result: { allowed: false, retryAfterSeconds } };
  }

  window.count += 1;
  return { window, result: ALLOWED };
}

function removeExpired(bucket: BucketWindows, now: number): void {
  let nextExpiryAt = Number.POSITIVE_INFINITY;
  for (const [key, window] of bucket.keys) {
    if (window.resetAt <= now) {
      bucket.keys.delete(key);
    } else {
      nextExpiryAt = Math.min(nextExpiryAt, window.resetAt);
    }
  }
  bucket.nextExpiryAt = nextExpiryAt;
  if (bucket.overflow && bucket.overflow.resetAt <= now) {
    bucket.overflow = undefined;
  }
}

/**
 * In-memory fixed windows with a capacity per bucket.
 * A live window is never evicted, so a flood can't reset another client's count.
 */
export class FixedWindowTable {
  private readonly buckets = new Map<string, BucketWindows>();
  private readonly maxWindowsPerBucket: number;
  private readonly sweepEveryInserts: number;
  private readonly logger?: WarnLogger;
  private insertsSinceSweep = 0;
  private scans = 0;

  constructor(options: FixedWindowTableOptions = {}) {
    this.maxWindowsPerBucket = Math.max(1, options.maxWindowsPerBucket ?? 10_000);
    this.sweepEveryInserts = Math.max(1, options.sweepEveryInserts ?? 1_000);
    this.logger = options.logger;
  }

  consume(options: FixedWindowLimitOptions, now: number): RateLimitCheckResult {
    const bucket = this.bucketFor(options.bucket);
    const key = this.resolveKey(bucket, options.key, now);
    if (key === null) {
      return this.consumeOverflow(bucket, options, now);
    }

    const { window, result } = advanceWindow(bucket.keys.get(key), options, now);
    bucket.keys.set(key, window);
    bucket.nextExpiryAt = Math.min(bucket.nextExpiryAt, window.resetAt);
    return result;
  }

  size(): number {
    let total = 0;
    for (const bucket of this.buckets.values()) {
      total += bucket.keys.size;
    }
    return total;
  }

  /** Number of bucket scans for expired windows, for tests and diagnostics. */
  scanCount(): number {
    return this.scans;
  }

  clear(): void {
    this.buckets.clear();
    this.insertsSinceSweep = 0;
  }

  private consumeOverflow(
    bucket: BucketWindows,
    options: FixedWindowLimitOptions,
    now: number,
  ): RateLimitCheckResult {
    const overflowLimit = options.limit * OVERFLOW_LIMIT_MULTIPLIER;
    if (!isLive(bucket.overflow, now)) {
      this.logger?.warn(
        {
          event: "rate_limit_bucket_saturated",
          bucket: options.bucket,
          max_windows_per_bucket: this.maxWindowsPerBucket,
          overflow_limit: overflowLimit,
        },
        "Rate limit bucket is full; new clients share the overflow counter",
      );
    }

    const overflowOptions = { limit: overflowLimit, windowMs: options.windowMs };
    const { window, result } = advanceWindow(bucket.overflow, overflowOptions, now);
    bucket.overflow = window;
    return result;
  }

  /** Returns the key to count against, or null for the bucket's overflow counter. */
  private resolveKey(bucket: BucketWindows, key: string, now: number): string | null {
    if (bucket.keys.has(key)) {
      return key;
    }

    this.noteInsert(now);
    if (bucket.keys.size >= this.maxWindowsPerBucket) {
      this.sweep(bucket, now);
    }
    return bucket.keys.size < this.maxWindowsPerBucket ? key : null;
  }

  private noteInsert(now: number): void {
    this.insertsSinceSweep += 1;
    if (this.insertsSinceSweep < this.sweepEveryInserts) {
      return;
    }

    this.insertsSinceSweep = 0;
    for (const bucket of this.buckets.values()) {
      this.sweep(bucket, now);
    }
  }

  private sweep(bucket: BucketWindows, now: number): void {
    if (now < bucket.nextExpiryAt) {
      return;
    }

    this.scans += 1;
    removeExpired(bucket, now);
  }

  private bucketFor(name: string): BucketWindows {
    const existing = this.buckets.get(name);
    if (existing) {
      return existing;
    }

    const bucket: BucketWindows = { keys: new Map(), nextExpiryAt: Number.POSITIVE_INFINITY };
    this.buckets.set(name, bucket);
    return bucket;
  }
}

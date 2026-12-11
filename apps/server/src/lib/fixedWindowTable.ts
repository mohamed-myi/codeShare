import type { FixedWindowLimitOptions, RateLimitCheckResult } from "./reliabilityStore.js";

interface FixedWindow {
  count: number;
  resetAt: number;
}

interface BucketWindows {
  keys: Map<string, FixedWindow>;
  /** Shared counter for new keys that arrive while the bucket is full. */
  overflow?: FixedWindow;
}

export interface FixedWindowTableOptions {
  /** Windows kept per bucket; new keys past this share one overflow counter. */
  maxWindowsPerBucket?: number;
  /** Expired windows are removed after this many new keys. */
  sweepEveryInserts?: number;
}

const ALLOWED: RateLimitCheckResult = { allowed: true, retryAfterSeconds: 0 };

function advanceWindow(
  window: FixedWindow | undefined,
  options: Pick<FixedWindowLimitOptions, "limit" | "windowMs">,
  now: number,
): { window: FixedWindow; result: RateLimitCheckResult } {
  if (!window || window.resetAt <= now) {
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
  for (const [key, window] of bucket.keys) {
    if (window.resetAt <= now) {
      bucket.keys.delete(key);
    }
  }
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
  private insertsSinceSweep = 0;

  constructor(options: FixedWindowTableOptions = {}) {
    this.maxWindowsPerBucket = Math.max(1, options.maxWindowsPerBucket ?? 10_000);
    this.sweepEveryInserts = Math.max(1, options.sweepEveryInserts ?? 1_000);
  }

  consume(options: FixedWindowLimitOptions, now: number): RateLimitCheckResult {
    const bucket = this.bucketFor(options.bucket);
    const key = this.resolveKey(bucket, options.key, now);
    const current = key === null ? bucket.overflow : bucket.keys.get(key);
    const { window, result } = advanceWindow(current, options, now);
    if (key === null) {
      bucket.overflow = window;
    } else {
      bucket.keys.set(key, window);
    }
    return result;
  }

  size(): number {
    let total = 0;
    for (const bucket of this.buckets.values()) {
      total += bucket.keys.size;
    }
    return total;
  }

  clear(): void {
    this.buckets.clear();
    this.insertsSinceSweep = 0;
  }

  /** Returns the key to count against, or null for the bucket's overflow counter. */
  private resolveKey(bucket: BucketWindows, key: string, now: number): string | null {
    if (bucket.keys.has(key)) {
      return key;
    }

    this.noteInsert(now);
    if (bucket.keys.size >= this.maxWindowsPerBucket) {
      removeExpired(bucket, now);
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
      removeExpired(bucket, now);
    }
  }

  private bucketFor(name: string): BucketWindows {
    const existing = this.buckets.get(name);
    if (existing) {
      return existing;
    }

    const bucket: BucketWindows = { keys: new Map() };
    this.buckets.set(name, bucket);
    return bucket;
  }
}

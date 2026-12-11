import { appMetrics } from "./metrics/appMetrics.js";
import { rateLimitKey } from "./networkSecurity.js";
import {
  MemoryReliabilityStore,
  type RateLimitCheckResult,
  type ReliabilityStore,
} from "./reliabilityStore.js";

/**
 * Fixed-window limiter keyed by bucket + client IP (IPv6 by /64).
 * Backed by memory in dev/test and Redis/Valkey in production.
 */
export class IpRateLimiter {
  constructor(private readonly store: ReliabilityStore = new MemoryReliabilityStore()) {}

  async consume(
    bucket: string,
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): Promise<RateLimitCheckResult> {
    const result = await this.store.consumeFixedWindow({
      bucket,
      key: rateLimitKey(key),
      limit,
      windowMs,
      now,
    });
    if (!result.allowed) {
      appMetrics.rateLimitRejections.inc();
    }
    return result;
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }
}

export interface RateLimitConsumer {
  consume(
    bucket: string,
    key: string,
    limit: number,
    windowMs: number,
    now?: number,
  ): Promise<RateLimitCheckResult> | RateLimitCheckResult;
  clear?(): Promise<void> | void;
}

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

interface ErrorLogger {
  error(fields: Record<string, unknown>, message: string): void;
}

export interface RateLimitCheck {
  limiter: RateLimitConsumer;
  bucket: string;
  key: string;
  limit: number;
  windowMs: number;
  logger: ErrorLogger;
  /** Extra log fields, such as the room and socket. */
  logContext?: Record<string, unknown>;
}

/**
 * Consumes 1 request from the limiter. Returns null when the limiter fails,
 * after logging rate_limit_check_failed, so callers can fail closed.
 */
export async function checkRateLimit(check: RateLimitCheck): Promise<RateLimitCheckResult | null> {
  try {
    return await check.limiter.consume(check.bucket, check.key, check.limit, check.windowMs);
  } catch (error) {
    check.logger.error(
      { event: "rate_limit_check_failed", bucket: check.bucket, ...check.logContext, err: error },
      "Rate limit check failed; rejecting the request",
    );
    return null;
  }
}

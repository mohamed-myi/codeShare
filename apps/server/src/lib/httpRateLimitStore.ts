import type { FastifyRateLimitStore, FastifyRateLimitStoreCtor } from "@fastify/rate-limit";
import type { FastifyBaseLogger } from "fastify";
import { z } from "zod";
import type { RateLimitConsumer } from "./ipRateLimiter.js";
import type { RateLimitCheckResult } from "./reliabilityStore.js";

interface PluginCount {
  current: number;
  ttl: number;
}

type IncrCallback = (error: Error | null, result?: PluginCount) => void;

interface HttpRateLimitStoreOptions {
  limiter: RateLimitConsumer;
  logger: FastifyBaseLogger;
  bucket: string;
  /** From the route's skipOnError; the plugin then serves the request on a store error. */
  failOpen: boolean;
}

// @fastify/rate-limit passes the merged route params, not the typed RouteOptions.
const routeParamsSchema = z.object({
  routeInfo: z.object({
    method: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    url: z.string().min(1),
  }),
  skipOnError: z.boolean().optional(),
});

function isPositiveInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value > 0;
}

function toPluginCount(result: RateLimitCheckResult, max: number, timeWindow: number): PluginCount {
  if (result.allowed) {
    // The store doesn't report the count, so the remaining and reset headers are turned off.
    return { current: 1, ttl: timeWindow };
  }

  return { current: max + 1, ttl: result.retryAfterSeconds * 1000 };
}

class HttpRateLimitStore implements FastifyRateLimitStore {
  constructor(private readonly options: HttpRateLimitStoreOptions) {}

  incr(key: string, callback: IncrCallback, timeWindow?: number, max?: number): void {
    const { bucket, limiter } = this.options;
    if (!isPositiveInteger(timeWindow) || !isPositiveInteger(max)) {
      callback(new Error(`HTTP rate limit for ${bucket} needs a positive max and window.`));
      return;
    }

    Promise.resolve()
      .then(() => limiter.consume(bucket, key, max, timeWindow))
      .then(
        (result) => callback(null, toPluginCount(result, max, timeWindow)),
        (error: unknown) => callback(this.reportFailure(error)),
      );
  }

  child(routeOptions: unknown): FastifyRateLimitStore {
    const { routeInfo, skipOnError } = routeParamsSchema.parse(routeOptions);
    const method = [routeInfo.method].flat().join(",");
    return new HttpRateLimitStore({
      ...this.options,
      bucket: `http:${method}:${routeInfo.url}`,
      failOpen: skipOnError === true,
    });
  }

  private reportFailure(error: unknown): Error {
    const failure = error instanceof Error ? error : new Error(String(error));
    const fields = { bucket: this.options.bucket, err: failure };
    if (this.options.failOpen) {
      this.options.logger.warn(
        { event: "rate_limit_store_failed_open", ...fields },
        "Rate limit store failed; serving the request without a limit",
      );
    } else {
      this.options.logger.error(
        { event: "rate_limit_store_failed_closed", ...fields },
        "Rate limit store failed; rejecting the request",
      );
    }
    return failure;
  }
}

/**
 * Store for @fastify/rate-limit that counts through the shared limiter,
 * so HTTP limits use the same backend (memory or Redis) as the socket limits.
 */
export function createHttpRateLimitStore(options: {
  limiter: RateLimitConsumer;
  logger: FastifyBaseLogger;
}): FastifyRateLimitStoreCtor {
  return class RootHttpRateLimitStore extends HttpRateLimitStore {
    constructor() {
      super({ ...options, bucket: "http", failOpen: false });
    }
  };
}

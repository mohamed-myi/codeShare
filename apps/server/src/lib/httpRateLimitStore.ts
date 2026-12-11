import type { FastifyRateLimitStore, FastifyRateLimitStoreCtor } from "@fastify/rate-limit";
import { z } from "zod";
import type { RateLimitConsumer } from "./ipRateLimiter.js";
import type { RateLimitCheckResult } from "./reliabilityStore.js";

interface PluginCount {
  current: number;
  ttl: number;
}

type IncrCallback = (error: Error | null, result?: PluginCount) => void;

// @fastify/rate-limit passes the merged route params, not the typed RouteOptions.
const routeParamsSchema = z.object({
  routeInfo: z.object({
    method: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    url: z.string().min(1),
  }),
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
  constructor(
    private readonly limiter: RateLimitConsumer,
    private readonly bucket: string,
  ) {}

  incr(key: string, callback: IncrCallback, timeWindow?: number, max?: number): void {
    if (!isPositiveInteger(timeWindow) || !isPositiveInteger(max)) {
      callback(new Error(`HTTP rate limit for ${this.bucket} needs a positive max and window.`));
      return;
    }

    Promise.resolve()
      .then(() => this.limiter.consume(this.bucket, key, max, timeWindow))
      .then(
        (result) => callback(null, toPluginCount(result, max, timeWindow)),
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
      );
  }

  child(routeOptions: unknown): FastifyRateLimitStore {
    const { routeInfo } = routeParamsSchema.parse(routeOptions);
    const method = [routeInfo.method].flat().join(",");
    return new HttpRateLimitStore(this.limiter, `http:${method}:${routeInfo.url}`);
  }
}

/**
 * Store for @fastify/rate-limit that counts through the shared limiter,
 * so HTTP limits use the same backend (memory or Redis) as the socket limits.
 */
export function createHttpRateLimitStore(limiter: RateLimitConsumer): FastifyRateLimitStoreCtor {
  return class RootHttpRateLimitStore extends HttpRateLimitStore {
    constructor() {
      super(limiter, "http");
    }
  };
}

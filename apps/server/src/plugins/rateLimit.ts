import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import { createHttpRateLimitStore } from "../lib/httpRateLimitStore.js";
import { IpRateLimiter, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { clientIpFromRequest } from "../lib/networkSecurity.js";

export interface RateLimitPluginOptions {
  config: Config;
  /** Shared limiter backed by the reliability store; defaults to a new in-memory one. */
  limiter?: RateLimitConsumer;
}

export async function registerRateLimit(
  app: FastifyInstance,
  options: RateLimitPluginOptions,
): Promise<void> {
  const { config } = options;
  await app.register(rateLimit, {
    global: false,
    store: createHttpRateLimitStore({
      limiter: options.limiter ?? new IpRateLimiter(),
      logger: app.log,
    }),
    addHeadersOnExceeding: { "x-ratelimit-remaining": false, "x-ratelimit-reset": false },
    keyGenerator(request) {
      return clientIpFromRequest(request, config);
    },
    errorResponseBuilder(request, context) {
      request.log.warn(
        {
          event: "rate_limit_exceeded",
          request_id: request.id,
          method: request.method,
          route: request.routeOptions.url ?? request.url,
          client_ip: clientIpFromRequest(request, config),
          status_code: context.statusCode,
          retry_after_seconds: context.after,
          limit: context.max,
          ttl_ms: context.ttl,
        },
        "Rate limit exceeded",
      );

      return {
        statusCode: context.statusCode,
        error: "Too Many Requests",
        message: `Rate limit exceeded, retry in ${context.after} seconds`,
      };
    },
  });
}

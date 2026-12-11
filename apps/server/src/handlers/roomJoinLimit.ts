import crypto from "node:crypto";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import type { RateLimitCheckResult } from "../lib/reliabilityStore.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

const JOIN_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;

/** Retries 1 token may make on a held seat before they count toward the join limit. */
export const SEAT_RETRY_LIMIT = 30;
const SEAT_RETRY_WINDOW_MS = 5 * 60 * 1000;

/** Counts 1 join attempt from the socket's IP. Null when the limiter fails. */
export function consumeJoinAttempt(
  context: RoomHandlerContext,
  roomCode: string,
): Promise<RateLimitCheckResult | null> {
  return checkRateLimit({
    limiter: context.deps.ipRateLimiter,
    bucket: "join-attempt",
    key: getClientIp(context.socket),
    limit: context.deps.joinAttemptsPerHour,
    windowMs: JOIN_ATTEMPT_WINDOW_MS,
    logger: context.logger,
    logContext: handlerLogContext(roomCode, context.socket),
  });
}

/** Counts 1 retry for a held seat. False when over the limit or the limiter fails. */
export async function isSeatRetryAllowed(
  context: RoomHandlerContext,
  roomCode: string,
  token: string,
): Promise<boolean> {
  const result = await checkRateLimit({
    limiter: context.deps.ipRateLimiter,
    bucket: "join-seat-retry",
    // A hash, since limiter keys become Redis key names.
    key: crypto.createHash("sha256").update(token).digest("hex").slice(0, 32),
    limit: SEAT_RETRY_LIMIT,
    windowMs: SEAT_RETRY_WINDOW_MS,
    logger: context.logger,
    logContext: handlerLogContext(roomCode, context.socket),
  });
  return result?.allowed === true;
}

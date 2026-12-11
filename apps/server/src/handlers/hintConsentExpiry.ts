import { SocketEvents } from "@codeshare/shared";
import { handlerLogContext } from "../lib/handlerContext.js";
import {
  type ExpireHintRequestResult,
  expireHintRequest,
  type ResolvedHintRequest,
} from "../models/hintRequests.js";
import { clearConsentTimer, setConsentTimer } from "./hintConsentTimers.js";
import type { HintContext } from "./hintContext.js";

// Wait before a consent timeout that the store rejected is tried again.
const CONSENT_RETRY_MS = 5_000;
// Past this, the next request or answer expires the request.
const CONSENT_MAX_ATTEMPTS = 3;

interface ConsentTimeout {
  requestId: string;
  // Store failures so far.
  failures: number;
}

/** Tells the room a request ended without a hint, and tells the requester it was denied. */
export function announceDenied(
  ctx: HintContext,
  options: { resolution: ResolvedHintRequest; reason: "peer_denied" | "consent_timeout" },
): void {
  const { resolution } = options;
  clearConsentTimer(resolution.requestId);
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, resolution.sync);
  ctx.logger.info({
    event: "hint_request_denied",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    requested_by: resolution.requesterId,
    reason: options.reason,
  });
  if (resolution.requesterSocketId) {
    ctx.io.to(resolution.requesterSocketId).emit(SocketEvents.HINT_DENIED);
  }
}

export function scheduleConsentTimeout(
  ctx: HintContext,
  options: { requestId: string; delayMs: number; failures?: number },
): void {
  const timeout = { requestId: options.requestId, failures: options.failures ?? 0 };
  setConsentTimer({
    roomCode: ctx.roomCode,
    requestId: options.requestId,
    delayMs: options.delayMs,
    onFire: () => void expirePendingRequest(ctx, timeout),
  });
}

async function expirePendingRequest(ctx: HintContext, timeout: ConsentTimeout): Promise<void> {
  const now = Date.now();
  let expired: ExpireHintRequestResult | undefined;
  try {
    expired = await ctx.deps.store.update(ctx.roomCode, (room) =>
      expireHintRequest(room, { requestId: timeout.requestId, now }),
    );
  } catch (err) {
    await retryConsentTimeout(ctx, { ...timeout, failures: timeout.failures + 1 }, err);
    return;
  }

  if (!expired || expired.kind === "stale") return;
  if (expired.kind === "not_due") {
    scheduleConsentTimeout(ctx, { ...timeout, delayMs: expired.remainingMs });
    return;
  }
  announceDenied(ctx, { resolution: expired.resolution, reason: "consent_timeout" });
}

async function retryConsentTimeout(
  ctx: HintContext,
  timeout: ConsentTimeout,
  err: unknown,
): Promise<void> {
  const logContext = handlerLogContext(ctx.roomCode, ctx.socket);
  if (timeout.failures >= CONSENT_MAX_ATTEMPTS) {
    ctx.logger.error({
      event: "hint_consent_timeout_abandoned",
      err,
      ...logContext,
      attempts: timeout.failures,
    });
    return;
  }
  ctx.logger.error({
    event: "hint_consent_timeout_failed",
    err,
    ...logContext,
    attempts: timeout.failures,
    retry_in_ms: CONSENT_RETRY_MS,
  });
  // A destroy can land while the update is in flight.
  if (!(await isRoomPresent(ctx))) return;
  scheduleConsentTimeout(ctx, { ...timeout, delayMs: CONSENT_RETRY_MS });
}

async function isRoomPresent(ctx: HintContext): Promise<boolean> {
  try {
    return (await ctx.deps.store.get(ctx.roomCode)) !== undefined;
  } catch {
    // The attempt cap still bounds the retries.
    return true;
  }
}

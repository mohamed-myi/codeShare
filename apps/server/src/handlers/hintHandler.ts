import crypto from "node:crypto";
import type { EventRejectedPayload } from "@codeshare/shared";
import { SocketEvents, TIMEOUTS } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { handlerLogContext } from "../lib/handlerContext.js";
import {
  approveHintRequest,
  cancelHintRequestOnDisconnect,
  denyHintRequest,
  type ExpireHintRequestResult,
  expireHintRequest,
  type HintRequestBlockReason,
  type HintResponseRefusal,
  type OpenHintRequestResult,
  openHintRequest,
  type ResolvedHintRequest,
} from "../models/hintRequests.js";
import { clearConsentTimer, setConsentTimer } from "./hintConsentTimers.js";
import {
  HINT_FAILED_MESSAGE,
  type HintContext,
  type HintHandlerDeps,
  rejectHint,
  rejectRoomGone,
  sendHintError,
} from "./hintContext.js";
import { deliverHint } from "./hintDelivery.js";

export type { HintHandlerDeps } from "./hintContext.js";

const DEFAULT_HINT_COOLDOWN_MS = 5_000;
// Wait before a consent timeout that the store rejected is tried again.
const CONSENT_RETRY_MS = 5_000;

const REQUEST_REJECTION_MESSAGES: Record<HintRequestBlockReason, string> = {
  not_in_room: "Join the room to request hints.",
  cooldown_active: "Please wait a few seconds before requesting another hint.",
  problem_not_selected: "Select a problem to request hints.",
  hint_limit_reached: "No more hints available.",
  execution_in_progress: "Cannot request hints while code is executing.",
  hint_request_pending: "A hint request is already pending.",
  hint_streaming_in_progress: "A hint is currently being delivered.",
};

interface ConsentSettings {
  cooldownMs: number;
  consentMs: number;
}

type OpenedRequest = Extract<OpenHintRequestResult, { kind: "pending" }>;
type RejectedRequest = Extract<OpenHintRequestResult, { kind: "rejected" }>;

async function handleHintRequest(ctx: HintContext, settings: ConsentSettings): Promise<void> {
  const now = Date.now();
  const requestId = crypto.randomUUID();
  const opened = await ctx.deps.store.update(ctx.roomCode, (room) =>
    openHintRequest(room, { socketId: ctx.socket.id, requestId, now, ...settings }),
  );
  if (!opened) {
    rejectRoomGone(ctx, "socket");
    return;
  }

  switch (opened.kind) {
    case "rejected":
      rejectOpenRequest(ctx, opened);
      return;
    case "solo":
      await deliverHint(ctx, { target: opened.target, scope: "socket" });
      return;
    case "pending":
      announcePendingRequest(ctx, { opened, consentMs: settings.consentMs });
  }
}

function rejectOpenRequest(ctx: HintContext, rejected: RejectedRequest): void {
  const extra =
    rejected.reason === "hint_limit_reached"
      ? { hints_used: rejected.hintsUsed, hint_limit: rejected.hintLimit }
      : undefined;
  rejectHint(
    ctx,
    { reason: rejected.reason, message: REQUEST_REJECTION_MESSAGES[rejected.reason], extra },
    "socket",
  );
  // HINT_ERROR clears the client's pending state, so send the request that is still pending.
  if (rejected.pendingNotice) {
    ctx.socket.emit(SocketEvents.HINT_PENDING, rejected.pendingNotice);
  }
}

function announcePendingRequest(
  ctx: HintContext,
  options: { opened: OpenedRequest; consentMs: number },
): void {
  const { opened } = options;
  ctx.logger.info({
    event: "hint_request_pending",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    requested_by: opened.requesterId,
  });
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, opened.sync);
  ctx.io.to(opened.approverSocketId).emit(SocketEvents.HINT_PENDING, opened.notice);
  scheduleConsentTimeout(ctx, { requestId: opened.requestId, delayMs: options.consentMs });
}

function scheduleConsentTimeout(
  ctx: HintContext,
  options: { requestId: string; delayMs: number },
): void {
  setConsentTimer({
    roomCode: ctx.roomCode,
    requestId: options.requestId,
    delayMs: options.delayMs,
    onFire: () => void expirePendingRequest(ctx, options.requestId),
  });
}

async function expirePendingRequest(ctx: HintContext, requestId: string): Promise<void> {
  const now = Date.now();
  let expired: ExpireHintRequestResult | undefined;
  try {
    expired = await ctx.deps.store.update(ctx.roomCode, (room) =>
      expireHintRequest(room, { requestId, now }),
    );
  } catch (err) {
    ctx.logger.error({
      event: "hint_consent_timeout_failed",
      err,
      ...handlerLogContext(ctx.roomCode, ctx.socket),
      retry_in_ms: CONSENT_RETRY_MS,
    });
    scheduleConsentTimeout(ctx, { requestId, delayMs: CONSENT_RETRY_MS });
    return;
  }

  if (!expired || expired.kind === "stale") return;
  if (expired.kind === "not_due") {
    scheduleConsentTimeout(ctx, { requestId, delayMs: expired.remainingMs });
    return;
  }
  announceDenied(ctx, { resolution: expired.resolution, reason: "consent_timeout" });
}

function announceDenied(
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

function refuseResponse(
  ctx: HintContext,
  options: { event: string; refusal: HintResponseRefusal | { kind: "expired" } },
): void {
  const reasons = {
    none: "No hint request is pending.",
    not_allowed: "Only the other participant can respond to a hint request.",
    expired: "The hint request expired.",
  };
  ctx.socket.emit(SocketEvents.EVENT_REJECTED, {
    event: options.event,
    reason: reasons[options.refusal.kind],
  } satisfies EventRejectedPayload);
}

async function handleHintApprove(ctx: HintContext): Promise<void> {
  const now = Date.now();
  const approved = await ctx.deps.store.update(ctx.roomCode, (room) =>
    approveHintRequest(room, { socketId: ctx.socket.id, now }),
  );
  if (!approved) {
    rejectRoomGone(ctx, "socket");
    return;
  }
  if (approved.kind === "none" || approved.kind === "not_allowed") {
    refuseResponse(ctx, { event: SocketEvents.HINT_APPROVE, refusal: approved });
    return;
  }
  if (approved.kind === "expired") {
    announceDenied(ctx, { resolution: approved.resolution, reason: "consent_timeout" });
    refuseResponse(ctx, { event: SocketEvents.HINT_APPROVE, refusal: approved });
    return;
  }

  clearConsentTimer(approved.resolution.requestId);
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, approved.resolution.sync);
  ctx.logger.info({
    event: "hint_request_approved",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
  });
  if (!approved.target) {
    rejectHint(
      ctx,
      { reason: "problem_not_selected", message: REQUEST_REJECTION_MESSAGES.problem_not_selected },
      "room",
    );
    return;
  }
  await deliverHint(ctx, { target: approved.target, scope: "room" });
}

async function handleHintDeny(ctx: HintContext): Promise<void> {
  const denied = await ctx.deps.store.update(ctx.roomCode, (room) =>
    denyHintRequest(room, { socketId: ctx.socket.id }),
  );
  if (!denied) {
    rejectRoomGone(ctx, "socket");
    return;
  }
  if (denied.kind !== "denied") {
    refuseResponse(ctx, { event: SocketEvents.HINT_DENY, refusal: denied });
    return;
  }
  announceDenied(ctx, { resolution: denied.resolution, reason: "peer_denied" });
}

// A store failure here leaves the request to its consent timeout.
async function handleParticipantDisconnect(ctx: HintContext): Promise<void> {
  const cancelled = await ctx.deps.store.update(ctx.roomCode, (room) =>
    cancelHintRequestOnDisconnect(room, { socketId: ctx.socket.id }),
  );
  if (!cancelled) return;

  clearConsentTimer(cancelled.requestId);
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, cancelled.sync);
  ctx.logger.info({
    event: "hint_request_cancelled",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    requested_by: cancelled.requesterId,
    reason: "participant_left",
  });
  if (cancelled.requesterSocketId) {
    ctx.io.to(cancelled.requesterSocketId).emit(SocketEvents.HINT_ERROR, {
      message: "The other participant left before answering. Request the hint again.",
    });
  }
}

async function runHintEvent(
  ctx: HintContext,
  handle: (ctx: HintContext) => Promise<void>,
): Promise<void> {
  try {
    await handle(ctx);
  } catch (err) {
    ctx.logger.error({
      event: "hint_event_failed",
      err,
      ...handlerLogContext(ctx.roomCode, ctx.socket),
    });
    sendHintError(ctx, HINT_FAILED_MESSAGE, "socket");
  }
}

export function registerHintHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: HintHandlerDeps,
): void {
  const settings: ConsentSettings = {
    cooldownMs: deps.hintCooldownMs ?? DEFAULT_HINT_COOLDOWN_MS,
    consentMs: deps.hintConsentMs ?? TIMEOUTS.HINT_CONSENT_MS,
  };
  const contextFor = (): HintContext | null => {
    const roomCode: unknown = socket.data.roomCode;
    return typeof roomCode === "string" ? { io, socket, logger, deps, roomCode } : null;
  };
  const on = (event: string, handle: (ctx: HintContext) => Promise<void>) => {
    socket.on(event, () => {
      const ctx = contextFor();
      if (ctx) void runHintEvent(ctx, handle);
    });
  };

  on(SocketEvents.HINT_REQUEST, (ctx) => handleHintRequest(ctx, settings));
  on(SocketEvents.HINT_APPROVE, handleHintApprove);
  on(SocketEvents.HINT_DENY, handleHintDeny);
  socket.on("disconnect", () => {
    const ctx = contextFor();
    if (!ctx) return;
    handleParticipantDisconnect(ctx).catch((err: unknown) => {
      logger.error({
        event: "hint_disconnect_cleanup_failed",
        err,
        ...handlerLogContext(ctx.roomCode, socket),
      });
    });
  });
}

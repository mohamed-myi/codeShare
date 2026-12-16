import crypto from "node:crypto";
import type { EventRejectedPayload, HintResponsePayload } from "@codeshare/shared";
import { hintResponseSchema, SocketEvents, TIMEOUTS } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { handlerLogContext } from "../lib/handlerContext.js";
import { committed, emitVersioned, withStateVersion } from "../lib/stateVersion.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import {
  approveHintRequest,
  cancelHintRequestOnDisconnect,
  denyHintRequest,
  type HintRequestBlockReason,
  type OpenHintRequestResult,
  openHintRequest,
  type ResolvedHintRequest,
  type UnresolvedHintResponse,
} from "../models/hintRequests.js";
import {
  announceDenied,
  cancelConsentTimeout,
  denialTarget,
  scheduleConsentTimeout,
} from "./hintConsentExpiry.js";
import {
  HINT_FAILED_MESSAGE,
  type HintContext,
  type HintHandlerDeps,
  rejectHint,
  rejectRoomGone,
  sendHintError,
} from "./hintContext.js";
import { deliverHint } from "./hintDelivery.js";

const DEFAULT_HINT_COOLDOWN_MS = 5_000;

const REQUEST_REJECTION_MESSAGES: Record<HintRequestBlockReason, string> = {
  not_in_room: "Join the room to request hints.",
  cooldown_active: "Please wait a few seconds before requesting another hint.",
  problem_not_selected: "Select a problem to request hints.",
  hint_limit_reached: "No more hints available.",
  execution_in_progress: "Cannot request hints while code is executing.",
  hint_request_pending: "A hint request is already pending.",
  hint_streaming_in_progress: "A hint is currently being delivered.",
};

type HintResponseEvent = typeof SocketEvents.HINT_APPROVE | typeof SocketEvents.HINT_DENY;

interface ConsentSettings {
  cooldownMs: number;
  consentMs: number;
}

type OpenedRequest = Extract<OpenHintRequestResult, { kind: "pending" }>;
type RejectedRequest = Extract<OpenHintRequestResult, { kind: "rejected" }>;

async function handleHintRequest(ctx: HintContext, settings: ConsentSettings): Promise<void> {
  const now = Date.now();
  const requestId = crypto.randomUUID();
  // Before the request is stored, so a pending request always has a timeout.
  const dueAt = now + settings.consentMs;
  await scheduleConsentTimeout(ctx.deps.deadlines, { roomCode: ctx.roomCode, requestId, dueAt });
  const opening = await ctx.deps.store.update(
    ctx.roomCode,
    committed((room) =>
      openHintRequest(room, { socketId: ctx.socket.id, requestId, now, ...settings }),
    ),
  );
  if (opening?.value.kind !== "pending") {
    void cancelConsentTimeout(denialTarget(ctx), requestId);
  }
  if (!opening) {
    rejectRoomGone(ctx, "socket");
    return;
  }
  const opened = opening.value;
  // Before the new request's events, so they don't clear the new prompt.
  if (opened.expired) {
    announceDenied(denialTarget(ctx), { resolution: opened.expired, reason: "consent_timeout" });
  }

  switch (opened.kind) {
    case "rejected":
      rejectOpenRequest(ctx, { ...opened, stateVersion: opening.stateVersion });
      return;
    case "solo":
      await deliverHint(ctx, { target: opened.target, scope: "socket" });
      return;
    case "pending":
      announcePendingRequest(ctx, opened);
  }
}

function rejectOpenRequest(
  ctx: HintContext,
  rejected: RejectedRequest & { stateVersion: number },
): void {
  const { reason, stateVersion } = rejected;
  const extra =
    reason === "hint_limit_reached"
      ? { hints_used: rejected.hintsUsed, hint_limit: rejected.hintLimit }
      : undefined;
  const message = REQUEST_REJECTION_MESSAGES[reason];
  rejectHint(ctx, { reason, message, extra, stateVersion }, "socket");
  // HINT_ERROR clears the client's pending state, so send the request that is still pending.
  if (rejected.pendingNotice) {
    emitVersioned(ctx.socket, SocketEvents.HINT_PENDING, {
      ...rejected.pendingNotice,
      stateVersion,
    });
  }
}

function announcePendingRequest(ctx: HintContext, opened: OpenedRequest): void {
  ctx.logger.info({
    event: "hint_request_pending",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    requested_by: opened.requesterId,
  });
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, opened.sync);
  emitVersioned(ctx.io.to(opened.approverSocketId), SocketEvents.HINT_PENDING, {
    ...opened.notice,
    stateVersion: opened.sync.stateVersion,
  });
}

function parseResponse(
  ctx: HintContext,
  options: { event: HintResponseEvent; payload: unknown },
): HintResponsePayload | null {
  return validatePayloadOrReject(ctx.socket, ctx.logger, hintResponseSchema, options.payload, {
    roomCode: ctx.roomCode,
    eventType: options.event === SocketEvents.HINT_APPROVE ? "hint_approve" : "hint_deny",
    onReject: (reason) => {
      ctx.socket.emit(SocketEvents.EVENT_REJECTED, {
        event: options.event,
        reason,
      } satisfies EventRejectedPayload);
    },
  });
}

/** Answers an approve or deny that resolved nothing, or only resolved a timeout. */
function answerUnresolved(
  ctx: HintContext,
  options: { event: HintResponseEvent; result: UnresolvedHintResponse },
): void {
  const { result } = options;
  if (result.kind === "mismatch") {
    ctx.logger.info({
      event: "hint_response_mismatch",
      ...handlerLogContext(ctx.roomCode, ctx.socket),
    });
    ctx.socket.emit(SocketEvents.ROOM_SYNC, result.sync);
    return;
  }
  if (result.kind === "expired") {
    announceDenied(denialTarget(ctx), { resolution: result.resolution, reason: "consent_timeout" });
  }
  const reasons = {
    none: "No hint request is pending.",
    not_allowed: "Only the other participant can respond to a hint request.",
    expired: "The hint request expired.",
  };
  ctx.socket.emit(SocketEvents.EVENT_REJECTED, {
    event: options.event,
    reason: reasons[result.kind],
  } satisfies EventRejectedPayload);
}

async function handleHintApprove(ctx: HintContext, payload: unknown): Promise<void> {
  const event = SocketEvents.HINT_APPROVE;
  const response = parseResponse(ctx, { event, payload });
  if (!response) return;
  const now = Date.now();
  const approved = await ctx.deps.store.update(ctx.roomCode, (room) =>
    approveHintRequest(room, { socketId: ctx.socket.id, requestId: response.requestId, now }),
  );
  if (!approved) {
    rejectRoomGone(ctx, "socket");
    return;
  }
  if (approved.kind !== "approved") {
    answerUnresolved(ctx, { event, result: approved });
    return;
  }

  void cancelConsentTimeout(denialTarget(ctx), approved.resolution.requestId);
  ctx.io.to(ctx.roomCode).emit(SocketEvents.ROOM_SYNC, approved.resolution.sync);
  ctx.logger.info({
    event: "hint_request_approved",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
  });
  if (!approved.target) {
    rejectHint(
      ctx,
      {
        reason: "problem_not_selected",
        message: REQUEST_REJECTION_MESSAGES.problem_not_selected,
        stateVersion: approved.resolution.sync.stateVersion,
      },
      "room",
    );
    return;
  }
  await deliverHint(ctx, { target: approved.target, scope: "room" });
}

async function handleHintDeny(ctx: HintContext, payload: unknown): Promise<void> {
  const event = SocketEvents.HINT_DENY;
  const response = parseResponse(ctx, { event, payload });
  if (!response) return;
  const now = Date.now();
  const denied = await ctx.deps.store.update(ctx.roomCode, (room) =>
    denyHintRequest(room, { socketId: ctx.socket.id, requestId: response.requestId, now }),
  );
  if (!denied) {
    rejectRoomGone(ctx, "socket");
    return;
  }
  if (denied.kind !== "denied") {
    answerUnresolved(ctx, { event, result: denied });
    return;
  }
  announceDenied(denialTarget(ctx), { resolution: denied.resolution, reason: "peer_denied" });
}

/** A socket that left the room, by a disconnect or by Leave room. */
export interface ParticipantExit {
  io: Server;
  socket: Socket;
  logger: Logger;
  roomCode: string;
  deps: Pick<HintHandlerDeps, "store" | "deadlines">;
}

/**
 * Clears a pending hint request from or to the socket that left, and tells a requester who
 * stays. A store failure rejects, and the request is left to its consent timeout.
 */
export async function cancelHintOnParticipantExit(exit: ParticipantExit): Promise<void> {
  const cancelled = await exit.deps.store.update(exit.roomCode, (room) =>
    cancelHintRequestOnDisconnect(room, { socketId: exit.socket.id }),
  );
  if (cancelled) announceHintCancellation(exit, cancelled);
}

export function announceHintCancellation(
  exit: ParticipantExit,
  cancelled: ResolvedHintRequest,
): void {
  const logFields = handlerLogContext(exit.roomCode, exit.socket);
  void cancelConsentTimeout(
    {
      io: exit.io,
      logger: exit.logger,
      deadlines: exit.deps.deadlines,
      roomCode: exit.roomCode,
      logFields,
    },
    cancelled.requestId,
  );
  exit.io.to(exit.roomCode).emit(SocketEvents.ROOM_SYNC, cancelled.sync);
  exit.logger.info({
    event: "hint_request_cancelled",
    ...logFields,
    requested_by: cancelled.requesterId,
    reason: "participant_left",
  });
  if (cancelled.requesterSocketId) {
    const message = "The other participant left before answering. Request the hint again.";
    exit.io
      .to(cancelled.requesterSocketId)
      .emit(SocketEvents.HINT_ERROR, withStateVersion({ message }, cancelled.sync.stateVersion));
  }
}

async function runHintEvent(ctx: HintContext, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    ctx.logger.error({
      event: "hint_event_failed",
      err,
      ...handlerLogContext(ctx.roomCode, ctx.socket),
    });
    sendHintError(ctx, { message: HINT_FAILED_MESSAGE, stateVersion: undefined }, "socket");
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
  const on = (event: string, handle: (ctx: HintContext, payload: unknown) => Promise<void>) => {
    socket.on(event, (payload: unknown) => {
      const ctx = contextFor();
      if (ctx) void runHintEvent(ctx, () => handle(ctx, payload));
    });
  };

  on(SocketEvents.HINT_REQUEST, (ctx) => handleHintRequest(ctx, settings));
  on(SocketEvents.HINT_APPROVE, handleHintApprove);
  on(SocketEvents.HINT_DENY, handleHintDeny);
  socket.on("disconnect", () => {
    const ctx = contextFor();
    if (!ctx) return;
    const cleanup = cancelHintOnParticipantExit(ctx).catch((err: unknown) => {
      logger.error({
        event: "hint_disconnect_cleanup_failed",
        err,
        ...handlerLogContext(ctx.roomCode, socket),
      });
    });
    deps.disconnectWork?.track(cleanup);
  });
}

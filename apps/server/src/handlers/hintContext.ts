import type { Hint, HintDonePayload, Problem } from "@codeshare/shared";
import { formatRetryAfter, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import type { DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { type EmissionScope, emitScopedEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import type { PendingWork } from "../lib/pendingWork.js";
import { emitVersioned, withStateVersion } from "../lib/stateVersion.js";
import type { HintBlockReason } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { HintMessage } from "../services/HintService.js";

export interface HintHandlerDeps {
  store: RoomStore;
  deadlines: DeadlineScheduler;
  loadDoc: (roomCode: string) => Promise<Y.Doc>;
  groqClient?: {
    streamCompletion(messages: HintMessage[]): AsyncGenerator<string>;
  };
  enableLLMHintFallback: boolean;
  enableImportedProblemHints: boolean;
  maxLLMPromptChars: number;
  maxLLMHintChars: number;
  maxLLMCallsPerRoom: number;
  hintConsentMs?: number;
  hintCooldownMs?: number;
  ipRateLimiter?: RateLimitConsumer;
  llmLimiter?: OperationLimiter;
  llmCallsPerHourPerIp?: number;
  llmDailyLimit?: number;
  findStoredHint: (problemId: string, hintsUsed: number) => Promise<Hint | null>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  disconnectWork?: PendingWork;
}

export interface HintContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: HintHandlerDeps;
  roomCode: string;
}

export interface HintRejection {
  reason: string;
  message: string;
  extra?: Record<string, unknown>;
  level?: "info" | "warn" | "error";
  stateVersion?: number;
}

export const HINT_FAILED_MESSAGE = "Failed to retrieve hint. Please try again.";

const HINT_BLOCK_MESSAGES: Record<HintBlockReason, string> = {
  problem_changed: "The problem changed before the hint was ready. Request a new hint.",
  hint_streaming_in_progress: "A hint is currently being delivered.",
  hint_limit_reached: "No more hints available.",
  hint_already_delivered: "That hint was already delivered. Request another hint.",
  room_llm_limit_reached: "AI hint limit for this room has been reached.",
};

export function blockRejection(reason: HintBlockReason): HintRejection {
  return { reason, message: HINT_BLOCK_MESSAGES[reason] };
}

export function logHintEvent(
  logger: Logger,
  level: HintRejection["level"],
  payload: Record<string, unknown>,
): void {
  switch (level) {
    case "warn":
      logger.warn(payload);
      return;
    case "error":
      logger.error(payload);
      return;
    default:
      logger.info(payload);
  }
}

/** Sends HINT_ERROR to the requesting socket, or to the room once both users are involved. */
/** `stateVersion` is required so a send after a commit can't leave it out by mistake. */
export function sendHintError(
  ctx: HintContext,
  error: { message: string; stateVersion: number | undefined },
  scope: EmissionScope,
): void {
  emitScopedEvent(
    { socket: ctx.socket, io: ctx.io, roomCode: ctx.roomCode },
    SocketEvents.HINT_ERROR,
    withStateVersion({ message: error.message }, error.stateVersion),
    scope,
  );
}

export function rejectHint(ctx: HintContext, rejection: HintRejection, scope: EmissionScope): void {
  logHintEvent(ctx.logger, rejection.level, {
    event: "hint_request_rejected",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    ...rejection.extra,
    reason: rejection.reason,
  });
  sendHintError(ctx, { message: rejection.message, stateVersion: rejection.stateVersion }, scope);
}

export function rejectRoomGone(ctx: HintContext, scope: EmissionScope): void {
  rejectHint(
    ctx,
    { reason: "room_not_found", message: "This room is no longer available." },
    scope,
  );
}

export function emitHintDelivered(
  ctx: HintContext,
  delivery: HintDonePayload & { source: "stored" | "llm"; stateVersion: number },
): void {
  appMetrics.hintsDelivered.inc();
  ctx.logger.info({
    event: "hint_delivered",
    ...handlerLogContext(ctx.roomCode, ctx.socket),
    source: delivery.source,
    hints_remaining: delivery.hintsRemaining,
  });
  emitVersioned(ctx.io.to(ctx.roomCode), SocketEvents.HINT_DONE, {
    fullHint: delivery.fullHint,
    hintsRemaining: delivery.hintsRemaining,
    problemId: delivery.problemId,
    stateVersion: delivery.stateVersion,
  });
}

/** A failed delivery. `stateVersion` is the commit made before the failure was sent, if any. */
export interface HintDeliveryFailure {
  err: unknown;
  scope: EmissionScope;
  stateVersion: number | undefined;
}

export function reportHintDeliveryError(ctx: HintContext, failure: HintDeliveryFailure): void {
  const { err, scope, stateVersion } = failure;
  if (isOperationLimitExceededError(err)) {
    ctx.logger.warn({
      event: "hint_request_rejected",
      ...handlerLogContext(ctx.roomCode, ctx.socket),
      operation: err.operation,
      retry_after_seconds: err.retryAfterSeconds,
      reason: "server_capacity_reached",
    });
    const message = `AI hint service is busy. ${formatRetryAfter(err.retryAfterSeconds)}`;
    sendHintError(ctx, { message, stateVersion }, scope);
    return;
  }

  ctx.logger.error(
    {
      event: "hint_delivery_failed",
      err,
      ...handlerLogContext(ctx.roomCode, ctx.socket),
      ...dependencyErrorLogFields(err),
    },
    "Failed to deliver hint",
  );
  sendHintError(ctx, { message: HINT_FAILED_MESSAGE, stateVersion }, scope);
}

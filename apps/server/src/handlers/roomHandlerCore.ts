import crypto from "node:crypto";
import type {
  EventRejectedPayload,
  ProblemLoadedPayload,
  UserJoinPayload,
} from "@codeshare/shared";
import { SocketEvents, userJoinSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { generateReconnectToken } from "../lib/reconnectToken.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { RoomStore } from "../models/RoomStore.js";
import {
  applyJoin,
  type JoinOutcome,
  type JoinRequest,
  type JoinView,
  joinViewForSocket,
} from "../models/roomLifecycle.js";
import { problemService } from "../services/ProblemService.js";
import { cancelGraceTimer, handleDisconnect } from "./roomDisconnectHandler.js";

export interface RoomHandlerDeps {
  ipRateLimiter: RateLimitConsumer;
  joinAttemptsPerHour: number;
}

export interface RoomHandlerContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  store: RoomStore;
  deps: RoomHandlerDeps;
}

type SeatedOutcome = Extract<JoinOutcome, JoinView>;

const JOIN_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;
const RECONNECT_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
const JOIN_UNAVAILABLE_MESSAGE = "Joining is unavailable right now. Try again shortly.";

export async function handleUserJoin(
  context: RoomHandlerContext,
  rawPayload: unknown,
): Promise<void> {
  const parsed = validatePayloadOrReject(
    context.socket,
    context.logger,
    userJoinSchema,
    rawPayload,
    {
      eventType: "room_join",
      invalidMessage: "Invalid join payload.",
      onReject: (message) => emitJoinRejected(context.socket, message),
    },
  );
  if (!parsed) {
    return;
  }

  const roomCode = getSocketRoomCode(context.socket);
  const payload = parsed as UserJoinPayload;
  context.logger.debug(
    {
      event: "room_join_processing",
      socket_id: context.socket.id,
      ...handlerLogContext(roomCode, context.socket),
      reconnecting: Boolean(payload.reconnectToken),
    },
    "Processing user join",
  );

  try {
    await joinRoom(context, roomCode, payload);
  } catch (err) {
    context.logger.error(
      {
        event: "room_join_failed",
        err,
        socket_id: context.socket.id,
        ...handlerLogContext(roomCode, context.socket),
      },
      "User join failed",
    );
    emitJoinRejected(context.socket, JOIN_UNAVAILABLE_MESSAGE);
  }
}

async function joinRoom(
  context: RoomHandlerContext,
  roomCode: string,
  payload: UserJoinPayload,
): Promise<void> {
  const snapshot = await context.store.get(roomCode);
  if (!snapshot) {
    rejectJoin(context, roomCode, "room_not_found", "Room not found.");
    return;
  }

  // A socket that already joined skips the rate limit. The mutator checks this again.
  const current = joinViewForSocket(snapshot, context.socket.id);
  if (current) {
    await finishJoin(context, roomCode, { kind: "duplicate", ...current });
    return;
  }

  if (await isJoinRateLimited(context, roomCode)) {
    return;
  }

  const request = buildJoinRequest(context, roomCode, payload);
  const outcome = await context.store.update(roomCode, (room) => applyJoin(room, request));
  if (!outcome) {
    rejectJoin(context, roomCode, "room_not_found", "Room not found.");
    return;
  }
  if (outcome.kind === "full") {
    rejectFullRoom(context, roomCode);
    return;
  }
  await finishJoin(context, roomCode, outcome);
}

function buildJoinRequest(
  context: RoomHandlerContext,
  roomCode: string,
  payload: UserJoinPayload,
): JoinRequest {
  return {
    socketId: context.socket.id,
    displayName: payload.displayName,
    reconnectToken: validReconnectToken(context, roomCode, payload.reconnectToken),
    newUserId: crypto.randomUUID(),
    newReconnectToken: generateReconnectToken(),
    nowMs: Date.now(),
  };
}

function validReconnectToken(
  context: RoomHandlerContext,
  roomCode: string,
  token: string | undefined,
): string | null {
  if (!token) {
    return null;
  }
  if (RECONNECT_TOKEN_PATTERN.test(token)) {
    return token;
  }
  context.logger.debug(
    {
      event: "room_reconnect_token_invalid",
      socket_id: context.socket.id,
      ...handlerLogContext(roomCode, context.socket),
    },
    "Invalid reconnect token format",
  );
  return null;
}

async function finishJoin(
  context: RoomHandlerContext,
  roomCode: string,
  outcome: SeatedOutcome,
): Promise<void> {
  if (!context.socket.connected) {
    // The socket closed during the join, so its disconnect may have found no user to release.
    await handleDisconnect(context);
    return;
  }
  // Only while the socket is open, so a timer from its own disconnect is never cancelled.
  if (outcome.kind === "reconnected") {
    cancelGraceTimer(roomCode, outcome.user.id);
  }

  await emitJoinedPayload(context, roomCode, outcome);
  if (outcome.kind !== "duplicate") {
    emitPresenceBroadcast(context.socket, roomCode, outcome);
  }
  logSeated(context, roomCode, outcome);
}

function logSeated(context: RoomHandlerContext, roomCode: string, outcome: SeatedOutcome): void {
  const fields = { ...handlerLogContext(roomCode, context.socket), user_id: outcome.user.id };
  if (outcome.kind === "duplicate") {
    context.logger.info(
      { event: "room_join_duplicate_ignored", ...fields, socket_id: context.socket.id },
      "Duplicate join ignored for existing socket",
    );
    return;
  }
  if (outcome.kind === "reconnected") {
    context.logger.info({ event: "room_user_reconnected", ...fields }, "User reconnected");
    return;
  }
  context.logger.info(
    { event: "room_user_joined", ...fields, role: outcome.user.role },
    "User joined room",
  );
}

function rejectFullRoom(context: RoomHandlerContext, roomCode: string): void {
  context.logger.warn(
    {
      event: "room_join_rejected",
      socket_id: context.socket.id,
      ...handlerLogContext(roomCode, context.socket),
      reason: "room_full",
    },
    "Rejected user join: room full",
  );
  context.socket.emit(SocketEvents.ROOM_FULL, {});
  context.socket.disconnect(true);
}

function rejectJoin(
  context: RoomHandlerContext,
  roomCode: string | undefined,
  rejectionReason: string,
  clientReason: string,
): void {
  context.logger.warn(
    {
      event: "room_join_rejected",
      socket_id: context.socket.id,
      ...handlerLogContext(roomCode, context.socket),
      reason: rejectionReason,
    },
    `Rejected user join: ${rejectionReason.replaceAll("_", " ")}`,
  );
  emitJoinRejected(context.socket, clientReason);
}

function emitJoinRejected(socket: Socket, clientReason: string, retryAfterSeconds?: number): void {
  const payload: EventRejectedPayload = {
    event: SocketEvents.USER_JOIN,
    reason: clientReason,
    retryAfterSeconds,
  };
  socket.emit(SocketEvents.EVENT_REJECTED, payload);
}

async function isJoinRateLimited(context: RoomHandlerContext, roomCode: string): Promise<boolean> {
  const clientIp = getClientIp(context.socket);
  const joinCheck = await checkRateLimit({
    limiter: context.deps.ipRateLimiter,
    bucket: "join-attempt",
    key: clientIp,
    limit: context.deps.joinAttemptsPerHour,
    windowMs: JOIN_ATTEMPT_WINDOW_MS,
    logger: context.logger,
    logContext: handlerLogContext(roomCode, context.socket),
  });
  if (!joinCheck) {
    emitJoinRejected(context.socket, JOIN_UNAVAILABLE_MESSAGE);
    return true;
  }
  if (joinCheck.allowed) {
    return false;
  }

  context.logger.warn(
    {
      event: "room_join_rejected",
      socket_id: context.socket.id,
      ...handlerLogContext(roomCode, context.socket),
      client_ip: clientIp,
      retry_after_seconds: joinCheck.retryAfterSeconds,
      reason: "rate_limited",
    },
    "Rejected user join: rate limited",
  );
  emitJoinRejected(
    context.socket,
    `Too many join attempts. Try again in ${joinCheck.retryAfterSeconds}s.`,
    joinCheck.retryAfterSeconds,
  );
  return true;
}

async function emitJoinedPayload(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  context.socket.join(roomCode);
  context.socket.emit(SocketEvents.USER_JOINED, {
    userId: view.user.id,
    displayName: view.user.displayName,
    role: view.user.role,
    mode: view.mode,
    reconnectToken: view.user.reconnectToken,
    yjsToken: view.yjsToken,
  });

  await emitRoomHydration(context, roomCode, view);
}

async function emitRoomHydration(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  const { socket, logger } = context;
  socket.emit(SocketEvents.ROOM_SYNC, view.sync);
  const problemId = view.sync.problemId;
  if (!problemId) {
    return;
  }

  try {
    const detail = await problemService.getById(problemId);
    if (!detail) {
      logger.warn(
        {
          event: "room_hydration_problem_missing",
          ...handlerLogContext(roomCode, socket),
          problem_id: problemId,
        },
        "Active problem could not be loaded during room hydration",
      );
      return;
    }

    const payload: ProblemLoadedPayload = {
      problem: detail,
      visibleTestCases: detail.visibleTestCases,
      boilerplate: detail.boilerplate?.template ?? "",
      parameterNames: detail.boilerplate?.parameterNames ?? [],
    };
    socket.emit(SocketEvents.PROBLEM_LOADED, payload);
  } catch (err) {
    logger.error(
      {
        event: "room_hydration_failed",
        err,
        ...handlerLogContext(roomCode, socket),
        problem_id: problemId,
      },
      "Failed to hydrate active problem during room join",
    );
  }
}

function emitPresenceBroadcast(socket: Socket, roomCode: string, view: JoinView): void {
  socket.to(roomCode).emit(SocketEvents.USER_JOINED, {
    userId: view.user.id,
    displayName: view.user.displayName,
    role: view.user.role,
    mode: view.mode,
    reconnectToken: "",
    yjsToken: "",
  });
}

function getSocketRoomCode(socket: Socket): string {
  return normalizeRoomCode((socket.data.roomCode as string | undefined) ?? "");
}

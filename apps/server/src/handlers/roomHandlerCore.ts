import crypto from "node:crypto";
import type { EventRejectedPayload, JoinRejectionCode, UserJoinPayload } from "@codeshare/shared";
import {
  formatRetryAfter,
  JOIN_REJECTION_CODES,
  SocketEvents,
  userJoinSchema,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type { DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import type { PendingWork } from "../lib/pendingWork.js";
import { generateReconnectToken } from "../lib/reconnectToken.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import type { RoomTimers } from "../lib/roomTimers.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { InstanceIdentity } from "../models/connectionOwner.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import {
  applyJoin,
  isConnectedUsersToken,
  type JoinOutcome,
  type JoinRequest,
  joinViewForSocket,
} from "../models/roomLifecycle.js";
import { cancelGraceExpiry } from "./roomDisconnectHandler.js";
import { consumeJoinAttempt, isSeatRetryAllowed } from "./roomJoinLimit.js";
import type { InterviewerStateReader } from "./roomJoinPayload.js";
import { emitJoinedPayload, emitPresenceBroadcast, viewAfterRoomJoin } from "./roomJoinPayload.js";
import { fetchLiveSocketIds, type SeatedJoin, undoDroppedJoin } from "./roomJoinRecovery.js";

export interface RoomHandlerDeps {
  ipRateLimiter: RateLimitConsumer;
  joinAttemptsPerHour: number;
  deadlines: DeadlineScheduler;
  // This instance's release retry timers.
  timers: RoomTimers;
  // Binds joined users here and judges other instances on a reconnect.
  instance: InstanceIdentity;
  disconnectWork?: PendingWork;
  // Problem import is on for this server. Sent in the join payload. Absent means off.
  isImportEnabled?: boolean;
  hintConsentMs?: number;
  // Reads the AI interviewer's stored state for the join's history. Absent when it can't run.
  interviewerStore?: InterviewerStateReader;
}

export interface RoomHandlerContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  store: RoomStore;
  deps: RoomHandlerDeps;
}

type SeatedOutcome = SeatedJoin["outcome"];
type CountedJoinOutcome = Exclude<JoinOutcome, { kind: "limit_required" }>;

const RECONNECT_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
const JOIN_UNAVAILABLE_MESSAGE = "Joining is unavailable right now. Try again shortly.";
const SESSION_ACTIVE_MESSAGE = "This session is already open in another tab.";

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
    await finishJoin(context, roomCode, {
      outcome: { kind: "duplicate", ...current },
      presentedToken: null,
    });
    return;
  }

  const reconnectToken = validReconnectToken(context, roomCode, payload.reconnectToken);
  // A retry on a seat a live connection holds skips the join limit while the room refuses it.
  const isSeatRetry =
    reconnectToken !== null &&
    isConnectedUsersToken(snapshot, reconnectToken) &&
    (await isSeatRetryAllowed(context, roomCode, reconnectToken));
  if (!isSeatRetry && (await isJoinRateLimited(context, roomCode))) {
    return;
  }

  const built = await buildJoinRequest(context, snapshot, {
    displayName: payload.displayName,
    reconnectToken,
  });
  // Sampled last, after the peer reads, so a bound seat's key outlives this write.
  const request: JoinRequest = {
    ...built,
    isBeating: context.deps.instance.canBindUsers(),
    hasPassedLimit: !isSeatRetry,
  };
  const outcome = await joinWithinLimit(context, roomCode, request);
  await answerJoin(context, roomCode, outcome, request.reconnectToken);
}

async function answerJoin(
  context: RoomHandlerContext,
  roomCode: string,
  outcome: CountedJoinOutcome | { kind: "rate_limited" } | undefined,
  presentedToken: string | null,
): Promise<void> {
  if (outcome?.kind === "rate_limited") {
    return;
  }
  if (!outcome) {
    rejectJoin(context, roomCode, "room_not_found", "Room not found.");
    return;
  }
  if (outcome.kind === "full") {
    rejectFullRoom(context, roomCode);
    return;
  }
  if (outcome.kind === "session_active") {
    rejectJoin(context, roomCode, JOIN_REJECTION_CODES.SESSION_ACTIVE, SESSION_ACTIVE_MESSAGE);
    return;
  }
  await finishJoin(context, roomCode, { outcome, presentedToken });
}

/** Runs the join. A seat retry the room doesn't refuse passes the join limit, then runs again. */
async function joinWithinLimit(
  context: RoomHandlerContext,
  roomCode: string,
  request: JoinRequest,
): Promise<CountedJoinOutcome | { kind: "rate_limited" } | undefined> {
  const outcome = await context.store.update(roomCode, (room) => applyJoin(room, request));
  if (outcome?.kind !== "limit_required") {
    return outcome;
  }
  if (await isJoinRateLimited(context, roomCode)) {
    return { kind: "rate_limited" };
  }
  // Sampled again, since the limit check took time.
  const counted: JoinRequest = {
    ...request,
    hasPassedLimit: true,
    isBeating: context.deps.instance.canBindUsers(),
  };
  const second = await context.store.update(roomCode, (room) => applyJoin(room, counted));
  if (second?.kind === "limit_required") {
    throw new Error("Join asked for the limit after passing it");
  }
  return second;
}

async function buildJoinRequest(
  context: RoomHandlerContext,
  snapshot: Room,
  { displayName, reconnectToken }: { displayName: string; reconnectToken: string | null },
): Promise<Omit<JoinRequest, "isBeating" | "hasPassedLimit">> {
  const { roomCode } = snapshot;
  const { instance } = context.deps;
  // Only a reconnect can reclaim a seat, so only a reconnect checks sockets and instances.
  return {
    socketId: context.socket.id,
    displayName,
    reconnectToken,
    liveSocketIds: reconnectToken ? await fetchLiveSocketIds(context, roomCode) : null,
    newUserId: crypto.randomUUID(),
    newReconnectToken: generateReconnectToken(),
    nowMs: Date.now(),
    instanceId: instance.id,
    deadInstanceIds: reconnectToken ? await findDeadInstances(context, snapshot) : [],
  };
}

/** Other instances that hold connected users in the room and whose heartbeat is gone. */
async function findDeadInstances(context: RoomHandlerContext, snapshot: Room): Promise<string[]> {
  const { instance } = context.deps;
  const owners = new Set<string>();
  for (const user of snapshot.users) {
    const owner = user.connectedInstanceId;
    if (user.connected && owner !== null && owner !== instance.id) owners.add(owner);
  }
  const dead: string[] = [];
  for (const owner of owners) {
    if ((await instance.liveness(owner)) === "dead") dead.push(owner);
  }
  if (dead.length > 0) {
    context.logger.info(
      {
        event: "room_reconnect_dead_instance",
        socket_id: context.socket.id,
        ...handlerLogContext(snapshot.roomCode, context.socket),
        dead_instance_ids: dead,
      },
      "Reconnect may take a seat from a dead instance",
    );
  }
  return dead;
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
  seated: SeatedJoin,
): Promise<void> {
  const { socket } = context;
  // Only a seated socket joins the Socket.io room, so a turned-away one gets no broadcasts.
  // A closed socket isn't joined: the adapter would keep it in the room.
  if (socket.connected) await socket.join(roomCode);
  const view = socket.connected ? await viewAfterRoomJoin(context, roomCode, seated.outcome) : null;
  if (!socket.connected) {
    // The socket closed during the join, so its disconnect may have found no user to release.
    await undoDroppedJoin(context, roomCode, seated);
    return;
  }
  if (!view) {
    await socket.leave(roomCode);
    rejectJoin(context, roomCode, "seat_lost", JOIN_UNAVAILABLE_MESSAGE);
    return;
  }
  // Sent while the socket is open and not awaited, so it lands before its disconnect's schedule.
  if (seated.outcome.kind === "reconnected") {
    void cancelGraceExpiry(context, roomCode, view.user.id);
  }

  await emitJoinedPayload(context, roomCode, view);
  if (seated.outcome.kind !== "duplicate") {
    emitPresenceBroadcast(context, roomCode, view, seated.outcome.kind === "joined");
  }
  logSeated(context, roomCode, { ...view, kind: seated.outcome.kind });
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
  emitJoinRejected(context.socket, clientReason, { code: clientCodeFor(rejectionReason) });
}

function clientCodeFor(rejectionReason: string): JoinRejectionCode {
  if (
    rejectionReason === JOIN_REJECTION_CODES.SESSION_ACTIVE ||
    rejectionReason === JOIN_REJECTION_CODES.ROOM_NOT_FOUND
  )
    return rejectionReason;
  return JOIN_REJECTION_CODES.JOIN_UNAVAILABLE;
}

function emitJoinRejected(
  socket: Socket,
  clientReason: string,
  extra: { retryAfterSeconds?: number; code?: JoinRejectionCode } = {},
): void {
  const payload: EventRejectedPayload = {
    event: SocketEvents.USER_JOIN,
    reason: clientReason,
    code: JOIN_REJECTION_CODES.JOIN_UNAVAILABLE,
    ...extra,
  };
  socket.emit(SocketEvents.EVENT_REJECTED, payload);
}

async function isJoinRateLimited(context: RoomHandlerContext, roomCode: string): Promise<boolean> {
  const clientIp = getClientIp(context.socket);
  const joinCheck = await consumeJoinAttempt(context, roomCode);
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
    `Too many join attempts. ${formatRetryAfter(joinCheck.retryAfterSeconds)}`,
    { code: JOIN_REJECTION_CODES.RATE_LIMITED, retryAfterSeconds: joinCheck.retryAfterSeconds },
  );
  return true;
}

function getSocketRoomCode(socket: Socket): string {
  return normalizeRoomCode((socket.data.roomCode as string | undefined) ?? "");
}

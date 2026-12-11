import { randomUUID } from "node:crypto";
import {
  interviewerTogglePayloadSchema,
  interviewerUserMessageSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import type { RateLimitCheckResult } from "../lib/reliabilityStore.js";
import type { RoomEvent } from "../lib/roomBus.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { withStateVersion } from "../lib/stateVersion.js";
import type { RoomStore } from "../models/RoomStore.js";
import {
  disabledStatePayload,
  disableInterviewerOn,
  enableInterviewerOn,
  INTERVIEWER_ENDED,
} from "../services/interviewer/interviewerRoom.js";
import { INTERVIEWER_UNAVAILABLE } from "../services/interviewer/outageNotices.js";

/** Sends interviewer events to whichever instance runs the room's interviewer. */
export interface InterviewerEvents {
  send(roomCode: string, event: RoomEvent): Promise<boolean>;
}

export interface InterviewerHandlerDeps {
  roomStore: RoomStore;
  /** Undefined when this server can't run the interviewer. */
  interviewers?: InterviewerEvents;
  enableInterviewer: boolean;
  ipRateLimiter: RateLimitConsumer;
  messagesPerHourPerIp: number;
  togglesPerHourPerIp: number;
}

type LimitedAction = "message" | "toggle" | "end";

const IP_LIMIT_WINDOW_MS = 60 * 60 * 1000;

const IP_LIMIT_MESSAGES: Record<LimitedAction, string> = {
  message: "Too many interviewer messages.",
  toggle: "Too many interviewer toggles.",
  end: "Too many End interview requests.",
};

type InterviewerSession = StoreHandlerSession<{
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: InterviewerHandlerDeps;
}>;

function emitError(session: Pick<InterviewerSession, "socket">, message: string): void {
  emitMessageEvent({ socket: session.socket }, SocketEvents.INTERVIEWER_ERROR, message);
}

function canControlInterviewer(session: InterviewerSession): boolean {
  if (session.room.mode !== "interview") {
    return true;
  }
  const user = session.room.users.find((candidate) => candidate.socketId === session.socket.id);
  return user?.role === "interviewer";
}

async function consumeLimit(
  session: InterviewerSession,
  action: LimitedAction,
  clientIp: string,
): Promise<RateLimitCheckResult> {
  // End has no config of its own, so it uses the toggle limit in a separate bucket.
  const limit =
    action === "message" ? session.deps.messagesPerHourPerIp : session.deps.togglesPerHourPerIp;
  return session.deps.ipRateLimiter.consume(
    `interviewer-${action}`,
    clientIp,
    limit,
    IP_LIMIT_WINDOW_MS,
  );
}

/** Consumes 1 per-IP request for the action; emits INTERVIEWER_ERROR when it's rejected. */
async function checkIpLimit(session: InterviewerSession, action: LimitedAction): Promise<boolean> {
  const clientIp = getClientIp(session.socket);
  const logContext = { ...handlerLogContext(session.roomCode, session.socket), action };
  let check: RateLimitCheckResult;
  try {
    check = await consumeLimit(session, action, clientIp);
  } catch (error) {
    session.logger.error(
      { event: "interviewer_rate_limit_check_failed", err: error, ...logContext },
      "Interviewer rate limit check failed",
    );
    emitError(session, INTERVIEWER_UNAVAILABLE);
    return false;
  }
  if (check.allowed) {
    return true;
  }

  session.logger.warn({
    event: "interviewer_request_rejected",
    ...logContext,
    client_ip: clientIp,
    retry_after_seconds: check.retryAfterSeconds,
    reason: "ip_limit_reached",
  });
  emitError(session, `${IP_LIMIT_MESSAGES[action]} Try again in ${check.retryAfterSeconds}s.`);
  return false;
}

/** The interviewer drops requests after End, so the handler answers the requester. */
function isSessionOpen(session: InterviewerSession): boolean {
  const { room, socket } = session;
  if (room.isInterviewerSessionEnded()) {
    emitError(session, INTERVIEWER_ENDED);
    return false;
  }
  const pending = room.pendingScorecard();
  if (pending) {
    // Not an error: the client ends its wait for the scorecard on any error.
    socket.emit(SocketEvents.SCORECARD_PENDING, { requestedBy: pending.trigger });
    return false;
  }
  return true;
}

/** Tells the user when the event couldn't reach the interviewer. */
async function sendEvent(session: InterviewerSession, event: RoomEvent): Promise<void> {
  const isSent = (await session.deps.interviewers?.send(session.roomCode, event)) ?? false;
  if (!isSent) {
    emitError(session, INTERVIEWER_UNAVAILABLE);
  }
}

async function enableAgent(session: InterviewerSession): Promise<void> {
  if (!session.deps.interviewers) {
    emitError(session, "The AI interviewer is not available on this server.");
    return;
  }

  const sessionId = randomUUID();
  const enabled = await session.updateRoom((room) => enableInterviewerOn(room, sessionId));
  if (!enabled) {
    return;
  }
  session.logger.info({
    event: "interviewer_enabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, enabled.sync);
  // The runner announces its state and greets once it starts.
  await sendEvent(session, { type: "interviewer_start" });
}

async function disableAgent(session: InterviewerSession): Promise<void> {
  const disabled = await session.updateRoom(disableInterviewerOn);
  if (!disabled) {
    return;
  }
  session.logger.info({
    event: "interviewer_disabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, disabled.sync);
  const state = disabledStatePayload(disabled.interventionsUsed);
  session.io
    .to(session.roomCode)
    .emit(SocketEvents.INTERVIEWER_STATE, withStateVersion(state, disabled.sync.stateVersion));
  // A runner that misses this stops on its next room read.
  await session.deps.interviewers?.send(session.roomCode, { type: "interviewer_stop" });
}

async function handleToggle(session: InterviewerSession, payload: unknown): Promise<void> {
  if (!session.deps.enableInterviewer) {
    emitError(session, "The AI interviewer is disabled on this server.");
    return;
  }

  const parsed = interviewerTogglePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    emitError(session, "Invalid interviewer toggle.");
    return;
  }

  if (!canControlInterviewer(session)) {
    emitError(session, "Only the interviewer can control the AI interviewer in interview mode.");
    return;
  }

  if (!(await checkIpLimit(session, "toggle"))) {
    return;
  }
  if (parsed.data.enabled) {
    await enableAgent(session);
    return;
  }
  if (session.room.interviewerEnabled) {
    await disableAgent(session);
  }
}

async function handleUserMessage(session: InterviewerSession, payload: unknown): Promise<void> {
  if (!session.room.interviewerEnabled || !isSessionOpen(session)) {
    return;
  }

  const parsed = interviewerUserMessageSchema.safeParse(payload);
  if (!parsed.success) {
    emitError(session, "Invalid message.");
    return;
  }

  const user = session.room.users.find((candidate) => candidate.socketId === session.socket.id);
  if (!user || !(await checkIpLimit(session, "message"))) {
    return;
  }

  await sendEvent(session, { type: "interviewer_user_message", text: parsed.data.text });
}

async function handleEnd(session: InterviewerSession): Promise<void> {
  if (!session.room.interviewerEnabled) {
    return;
  }

  if (!canControlInterviewer(session)) {
    emitError(session, "Only the interviewer can end the interview in interview mode.");
    return;
  }

  if (!isSessionOpen(session) || !(await checkIpLimit(session, "end"))) {
    return;
  }
  await sendEvent(session, { type: "interviewer_end" });
}

type InterviewerAction = (session: InterviewerSession, payload: unknown) => Promise<void>;

/** Runs the action on a fresh room read; a store failure becomes an error to the socket. */
function withSession(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: InterviewerHandlerDeps,
): (action: InterviewerAction, eventName: string) => (payload?: unknown) => Promise<void> {
  return (action, eventName) => async (payload) => {
    try {
      const session = await createStoreHandlerSession({
        socket,
        store: deps.roomStore,
        buildContext: () => ({ io, socket, logger, deps }),
      });
      if (session) {
        await action(session, payload);
      }
    } catch (error) {
      logger.error(
        {
          event: "interviewer_request_failed",
          err: error,
          socket_event: eventName,
          ...handlerLogContext(socket.data.roomCode as string, socket),
        },
        "Interviewer request failed",
      );
      emitError({ socket }, INTERVIEWER_UNAVAILABLE);
    }
  };
}

export function registerInterviewerHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: InterviewerHandlerDeps,
): void {
  const handle = withSession(io, socket, logger, deps);
  socket.on(SocketEvents.INTERVIEWER_TOGGLE, handle(handleToggle, SocketEvents.INTERVIEWER_TOGGLE));
  socket.on(
    SocketEvents.INTERVIEWER_USER_MESSAGE,
    handle(handleUserMessage, SocketEvents.INTERVIEWER_USER_MESSAGE),
  );
  socket.on(SocketEvents.INTERVIEWER_END, handle(handleEnd, SocketEvents.INTERVIEWER_END));
}

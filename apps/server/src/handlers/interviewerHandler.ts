import { randomUUID } from "node:crypto";
import {
  formatRetryAfter,
  INTERVIEW_TIMER_LIMITS,
  interviewerTogglePayloadSchema,
  interviewerUserMessageSchema,
  interviewTargetSetSchema,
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
import { emitVersioned, type VersionedRoomState, withStateVersion } from "../lib/stateVersion.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import {
  disabledStatePayload,
  disableInterviewerOn,
  enableInterviewerOn,
  INTERVIEW_OVER,
  INTERVIEWER_ENDED,
  isInterviewOver,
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

type LimitedAction = "message" | "toggle" | "end" | "target";

const IP_LIMIT_WINDOW_MS = 60 * 60 * 1000;

const IP_LIMIT_MESSAGES: Record<LimitedAction, string> = {
  message: "Too many interviewer messages.",
  toggle: "Too many interviewer toggles.",
  end: "Too many End interview requests.",
  target: "Too many timer target changes.",
};

const AGENT_OFF = "The AI interviewer is off.";
const INTERVIEW_ALREADY_ENDED = "The interview has already ended.";
const INTERVIEW_NOT_STARTED = "The interview starts when the first problem is picked.";
const AGENT_NOT_STARTED = "The AI interviewer starts when a problem is picked.";
const INVALID_TARGET = `The target must be a whole number of minutes from ${INTERVIEW_TIMER_LIMITS.MIN_TARGET_MINUTES} to ${INTERVIEW_TIMER_LIMITS.MAX_TARGET_MINUTES}.`;
const TARGET_FORBIDDEN = "Only the interviewer can set the target in an interview room.";
const TIMER_UNAVAILABLE = "The timer isn't available right now. Try again.";

type InterviewerSession = StoreHandlerSession<{
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: InterviewerHandlerDeps;
}>;

function emitError(session: Pick<InterviewerSession, "socket">, message: string): void {
  emitMessageEvent({ socket: session.socket }, SocketEvents.INTERVIEWER_ERROR, message);
}

/** The display name of the sender's seat, or undefined when it has none. */
function senderName(session: InterviewerSession): string | undefined {
  const { room, socket } = session;
  return room.users.find((candidate) => candidate.socketId === socket.id)?.displayName;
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
  // End and target have no config of their own, so they use the toggle limit in separate buckets.
  const limit =
    action === "message" ? session.deps.messagesPerHourPerIp : session.deps.togglesPerHourPerIp;
  return session.deps.ipRateLimiter.consume(
    `interviewer-${action}`,
    clientIp,
    limit,
    IP_LIMIT_WINDOW_MS,
  );
}

/**
 * Consumes 1 per-IP request for the action. Sends a rejection through `reject`, which is
 * INTERVIEWER_ERROR unless the action gives its own. `unavailable` is the text sent when the
 * check itself fails; target and timer-only End failures are timer failures.
 */
async function checkIpLimit(
  session: InterviewerSession,
  action: LimitedAction,
  reject: (message: string) => void = (message) => emitError(session, message),
  unavailable = action === "target" ? TIMER_UNAVAILABLE : INTERVIEWER_UNAVAILABLE,
): Promise<boolean> {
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
    reject(unavailable);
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
  reject(`${IP_LIMIT_MESSAGES[action]} ${formatRetryAfter(check.retryAfterSeconds)}`);
  return false;
}

/** The interviewer drops requests after End, so the handler answers the requester. */
function isSessionOpen(session: InterviewerSession): boolean {
  const { room, socket } = session;
  if (room.isInterviewerSessionEnded()) {
    // After the end of an interview no new session starts, so a pick doesn't help.
    emitError(session, isInterviewOver(room) ? INTERVIEW_OVER : INTERVIEWER_ENDED);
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
  if (parsed.data.enabled && isInterviewOver(session.room)) {
    emitError(session, INTERVIEW_OVER);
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

  // The author is the sender's own seat; anything the client sends for it is ignored.
  await sendEvent(session, {
    type: "interviewer_user_message",
    text: parsed.data.text,
    authorName: user.displayName,
    socketId: session.socket.id,
  });
}

/** The AI interviewer has a session that End can still close. Read from a snapshot. */
function isAgentSessionOpen(session: InterviewerSession): boolean {
  const { room } = session;
  return (
    room.interviewerEnabled && !room.isInterviewerSessionEnded() && room.pendingScorecard() === null
  );
}

/** Collaboration rooms have no timer, so End only reaches the AI interviewer. */
async function endAgentOnly(session: InterviewerSession): Promise<void> {
  if (!session.room.interviewerEnabled) {
    emitError(session, AGENT_OFF);
    return;
  }
  if (session.room.problemId === null) {
    // The runner has no problem to score, so it would drop the End.
    emitError(session, AGENT_NOT_STARTED);
    return;
  }
  if (!isSessionOpen(session) || !(await checkIpLimit(session, "end"))) {
    return;
  }
  await sendEvent(session, { type: "interviewer_end" });
}

/** Mutator: stops the timer. Null when it hadn't started or had already ended. */
function endInterviewOn(room: Room): VersionedRoomState | null {
  return room.endInterview() ? structuredClone(room.toSyncPayload()) : null;
}

/** Answers an End that has nothing left to stop. */
function rejectNothingToEnd(session: InterviewerSession): void {
  if (session.room.interviewerEnabled) {
    // Sends the AI interviewer's own answer: ended, or a scorecard pending.
    if (isSessionOpen(session)) emitError(session, INTERVIEW_ALREADY_ENDED);
    return;
  }
  const isEnded = session.room.interviewEndedAt !== null;
  emitError(session, isEnded ? INTERVIEW_ALREADY_ENDED : INTERVIEW_NOT_STARTED);
}

/**
 * Commits the end. Without an AI session a failed write is answered here with the timer text,
 * and the result is false; with one, the failure reaches the AI interviewer's text.
 */
async function endTimer(
  session: InterviewerSession,
  hasAgentSession: boolean,
): Promise<VersionedRoomState | null | undefined | false> {
  if (hasAgentSession) return session.updateRoom(endInterviewOn);
  try {
    return await session.updateRoom(endInterviewOn);
  } catch (error) {
    session.logger.error(
      {
        event: "interview_end_failed",
        err: error,
        ...handlerLogContext(session.roomCode, session.socket),
      },
      "Interview end failed",
    );
    emitError(session, TIMER_UNAVAILABLE);
    return false;
  }
}

/** Stops the timer, and ends the AI interviewer's session when it has one open. */
async function handleEnd(session: InterviewerSession): Promise<void> {
  if (!canControlInterviewer(session)) {
    emitError(session, "Only the interviewer can end the interview in interview mode.");
    return;
  }
  if (session.room.mode !== "interview") {
    await endAgentOnly(session);
    return;
  }

  if (session.room.interviewerEnabled && session.room.problemId === null) {
    // Before the first pick the AI has no problem to score, so its runner would drop the End.
    emitError(session, INTERVIEW_NOT_STARTED);
    return;
  }
  const hasAgentSession = isAgentSessionOpen(session);
  if (!session.room.isInterviewRunning() && !hasAgentSession) {
    rejectNothingToEnd(session);
    return;
  }
  // With no AI session open, End only stops the timer, so its failures are timer failures.
  const unavailable = hasAgentSession ? INTERVIEWER_UNAVAILABLE : TIMER_UNAVAILABLE;
  const reject = (message: string) => emitError(session, message);
  if (!(await checkIpLimit(session, "end", reject, unavailable))) {
    return;
  }

  const ended = await endTimer(session, hasAgentSession);
  if (ended === false) return;
  if (ended) {
    session.logger.info({
      event: "interview_ended",
      ...handlerLogContext(session.roomCode, session.socket),
      elapsed_ms: ended.interviewElapsedMs,
    });
    session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, ended);
    const endedBy = senderName(session);
    if (endedBy) {
      emitVersioned(session.io.to(session.roomCode), SocketEvents.INTERVIEW_ENDED, {
        endedBy,
        stateVersion: ended.stateVersion,
      });
    }
  }
  if (hasAgentSession) {
    await sendEvent(session, { type: "interviewer_end" });
  } else if (!ended) {
    // Another End won the race, or the room is gone. With no AI session, only the timer failed.
    emitError(session, ended === null ? INTERVIEW_ALREADY_ENDED : TIMER_UNAVAILABLE);
  }
}

function rejectTarget(session: InterviewerSession, reason: string): void {
  session.logger.info({
    event: "interview_target_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    reason,
  });
  session.socket.emit(SocketEvents.EVENT_REJECTED, {
    event: SocketEvents.INTERVIEW_TARGET_SET,
    reason,
  });
}

/** Mutator: sets the target while the interview hasn't ended. Null after the end. */
function setTargetOn(room: Room, minutes: number): VersionedRoomState | null {
  if (room.interviewEndedAt !== null) return null;
  room.interviewTargetMinutes = minutes;
  return structuredClone(room.toSyncPayload());
}

/** The middleware checks the role and mode first; this checks them again on a fresh read. */
async function handleTargetSet(session: InterviewerSession, payload: unknown): Promise<void> {
  const parsed = interviewTargetSetSchema.safeParse(payload);
  if (!parsed.success) {
    rejectTarget(session, INVALID_TARGET);
    return;
  }
  if (session.room.mode !== "interview" || !canControlInterviewer(session)) {
    rejectTarget(session, TARGET_FORBIDDEN);
    return;
  }
  if (session.room.interviewEndedAt !== null) {
    rejectTarget(session, INTERVIEW_ALREADY_ENDED);
    return;
  }
  if (!(await checkIpLimit(session, "target", (reason) => rejectTarget(session, reason)))) {
    return;
  }

  const { minutes } = parsed.data;
  const updated = await session.updateRoom((room) => setTargetOn(room, minutes));
  if (!updated) {
    rejectTarget(session, updated === null ? INTERVIEW_ALREADY_ENDED : TIMER_UNAVAILABLE);
    return;
  }
  session.logger.info({
    event: "interview_target_set",
    ...handlerLogContext(session.roomCode, session.socket),
    target_minutes: minutes,
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, updated);
  const setBy = senderName(session);
  if (setBy) {
    emitVersioned(session.socket.to(session.roomCode), SocketEvents.INTERVIEW_TARGET_CHANGED, {
      minutes,
      setBy,
      stateVersion: updated.stateVersion,
    });
  }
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
      if (eventName === SocketEvents.INTERVIEW_TARGET_SET) {
        // Target failures are timer failures, which the client shows from a rejection.
        socket.emit(SocketEvents.EVENT_REJECTED, { event: eventName, reason: TIMER_UNAVAILABLE });
        return;
      }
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
  socket.on(
    SocketEvents.INTERVIEW_TARGET_SET,
    handle(handleTargetSet, SocketEvents.INTERVIEW_TARGET_SET),
  );
}

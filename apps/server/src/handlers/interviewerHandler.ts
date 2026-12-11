import type { Problem } from "@codeshare/shared";
import {
  interviewerTogglePayloadSchema,
  interviewerUserMessageSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type { OpenAICompleteOptions, OpenAIMessage } from "../clients/OpenAIClient.js";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import type { OperationLimiter } from "../lib/operationLimiter.js";
import type { RateLimitCheckResult } from "../lib/reliabilityStore.js";
import { createHandlerSession } from "../lib/sessionFactory.js";
import type { Room } from "../models/Room.js";
import {
  destroyAgent,
  findAgent,
  getOrCreateAgent,
} from "../services/interviewer/agentRegistry.js";
import type { TriggerConfig } from "../services/interviewer/triggerEngine.js";
import type { RoomDocs } from "../ws/roomDocs.js";

interface RoomLookup {
  getRoom(roomCode: string): Room | undefined;
}

export interface InterviewerHandlerDeps {
  roomLookup: RoomLookup;
  retainDoc: RoomDocs["retainDoc"];
  openaiComplete?: (messages: OpenAIMessage[], options?: OpenAICompleteOptions) => Promise<string>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  reserveLLMCall: () => Promise<boolean>;
  llmLimiter?: OperationLimiter;
  enableInterviewer: boolean;
  triggerConfig?: Partial<TriggerConfig>;
  evaluationIntervalMs?: number;
  maxScorecards?: number;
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

interface InterviewerSession {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: InterviewerHandlerDeps;
  room: Room;
  roomCode: string;
}

function createSession(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: InterviewerHandlerDeps,
): InterviewerSession | null {
  return createHandlerSession(socket, io, logger, deps.roomLookup, () => ({
    io,
    socket,
    logger,
    deps,
  }));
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
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.INTERVIEWER_ERROR,
      "The AI interviewer is unavailable right now. Try again shortly.",
    );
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
  emitMessageEvent(
    { socket: session.socket },
    SocketEvents.INTERVIEWER_ERROR,
    `${IP_LIMIT_MESSAGES[action]} Try again in ${check.retryAfterSeconds}s.`,
  );
  return false;
}

function enableAgent(session: InterviewerSession): void {
  if (!session.deps.openaiComplete) {
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.INTERVIEWER_ERROR,
      "The AI interviewer is not available on this server.",
    );
    return;
  }

  session.room.interviewerEnabled = true;
  const complete = session.deps.openaiComplete;
  const agent = getOrCreateAgent(session.roomCode, {
    io: session.io,
    logger: session.logger,
    room: session.room,
    retainDoc: session.deps.retainDoc,
    findProblem: session.deps.findProblem,
    complete,
    reserveLLMCall: session.deps.reserveLLMCall,
    llmLimiter: session.deps.llmLimiter,
    triggerConfig: session.deps.triggerConfig,
    evaluationIntervalMs: session.deps.evaluationIntervalMs,
    maxScorecards: session.deps.maxScorecards,
  });

  session.logger.info({
    event: "interviewer_enabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, session.room.toSyncPayload());
  session.io.to(session.roomCode).emit(SocketEvents.INTERVIEWER_STATE, agent.getStatePayload());
}

function disableAgent(session: InterviewerSession): void {
  session.room.interviewerEnabled = false;
  destroyAgent(session.roomCode);
  session.logger.info({
    event: "interviewer_disabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, session.room.toSyncPayload());
  session.io.to(session.roomCode).emit(SocketEvents.INTERVIEWER_STATE, {
    enabled: false,
    phase: "awaiting_approach",
    interventionsUsed: session.room.interviewerInterventionsUsed,
    interventionLimit: 0,
    transcript: [],
  });
}

async function handleToggle(session: InterviewerSession, payload: unknown): Promise<void> {
  const { socket } = session;
  if (!session.deps.enableInterviewer) {
    emitMessageEvent(
      { socket },
      SocketEvents.INTERVIEWER_ERROR,
      "The AI interviewer is disabled on this server.",
    );
    return;
  }

  const parsed = interviewerTogglePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    emitMessageEvent({ socket }, SocketEvents.INTERVIEWER_ERROR, "Invalid interviewer toggle.");
    return;
  }

  if (!canControlInterviewer(session)) {
    emitMessageEvent(
      { socket },
      SocketEvents.INTERVIEWER_ERROR,
      "Only the interviewer can control the AI interviewer in interview mode.",
    );
    return;
  }

  if (!(await checkIpLimit(session, "toggle"))) {
    return;
  }
  if (parsed.data.enabled) {
    enableAgent(session);
    return;
  }
  if (session.room.interviewerEnabled) {
    disableAgent(session);
  }
}

async function handleUserMessage(session: InterviewerSession, payload: unknown): Promise<void> {
  if (!session.room.interviewerEnabled) {
    return;
  }

  const parsed = interviewerUserMessageSchema.safeParse(payload);
  if (!parsed.success) {
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.INTERVIEWER_ERROR,
      "Invalid message.",
    );
    return;
  }

  const user = session.room.users.find((candidate) => candidate.socketId === session.socket.id);
  if (!user || !(await checkIpLimit(session, "message"))) {
    return;
  }

  await findAgent(session.roomCode)?.handleUserMessage(user.displayName, parsed.data.text);
}

async function handleEnd(session: InterviewerSession): Promise<void> {
  if (!session.room.interviewerEnabled) {
    return;
  }

  if (!canControlInterviewer(session)) {
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.INTERVIEWER_ERROR,
      "Only the interviewer can end the interview in interview mode.",
    );
    return;
  }

  if (!(await checkIpLimit(session, "end"))) {
    return;
  }
  await findAgent(session.roomCode)?.endInterview();
}

export function registerInterviewerHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: InterviewerHandlerDeps,
): void {
  socket.on(SocketEvents.INTERVIEWER_TOGGLE, async (payload: unknown) => {
    const session = createSession(io, socket, logger, deps);
    if (session) {
      await handleToggle(session, payload);
    }
  });

  socket.on(SocketEvents.INTERVIEWER_USER_MESSAGE, async (payload: unknown) => {
    const session = createSession(io, socket, logger, deps);
    if (session) {
      await handleUserMessage(session, payload);
    }
  });

  socket.on(SocketEvents.INTERVIEWER_END, async () => {
    const session = createSession(io, socket, logger, deps);
    if (session) {
      await handleEnd(session);
    }
  });
}

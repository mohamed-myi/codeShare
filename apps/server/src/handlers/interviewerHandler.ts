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
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { setInterviewerEnabled } from "../models/interviewerBudget.js";
import type { RoomStore } from "../models/RoomStore.js";
import {
  destroyAgent,
  findAgent,
  getOrCreateAgent,
} from "../services/interviewer/agentRegistry.js";
import type { TriggerConfig } from "../services/interviewer/triggerEngine.js";
import type { RoomDocs } from "../ws/roomDocs.js";

export interface InterviewerHandlerDeps {
  store: RoomStore;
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

const UNAVAILABLE_MESSAGE = "The AI interviewer is unavailable right now. Try again shortly.";

interface InterviewerContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: InterviewerHandlerDeps;
}

type InterviewerSession = StoreHandlerSession<InterviewerContext>;

async function createSession(context: InterviewerContext): Promise<InterviewerSession | null> {
  try {
    return await createStoreHandlerSession({
      socket: context.socket,
      store: context.deps.store,
      buildContext: () => context,
    });
  } catch (error) {
    context.logger.error(
      {
        event: "interviewer_room_read_failed",
        err: error,
        ...handlerLogContext(context.socket.data.roomCode as string | undefined, context.socket),
      },
      "Failed to read the room for an interviewer request",
    );
    emitMessageEvent(
      { socket: context.socket },
      SocketEvents.INTERVIEWER_ERROR,
      UNAVAILABLE_MESSAGE,
    );
    return null;
  }
}

/** Saves the toggle. Emits an error and returns undefined when it can't. */
async function saveToggle(session: InterviewerSession, enabled: boolean) {
  try {
    const saved = await session.updateRoom((room) => setInterviewerEnabled(room, enabled));
    if (saved) return saved;
  } catch (error) {
    session.logger.error(
      {
        event: "interviewer_toggle_failed",
        err: error,
        ...handlerLogContext(session.roomCode, session.socket),
        enabled,
      },
      "Failed to save the interviewer toggle",
    );
  }
  emitMessageEvent({ socket: session.socket }, SocketEvents.INTERVIEWER_ERROR, UNAVAILABLE_MESSAGE);
  return undefined;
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
      UNAVAILABLE_MESSAGE,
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

async function enableAgent(session: InterviewerSession): Promise<void> {
  if (!session.deps.openaiComplete) {
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.INTERVIEWER_ERROR,
      "The AI interviewer is not available on this server.",
    );
    return;
  }

  const saved = await saveToggle(session, true);
  if (!saved) {
    return;
  }
  const complete = session.deps.openaiComplete;
  const agent = getOrCreateAgent(session.roomCode, {
    io: session.io,
    logger: session.logger,
    roomCode: session.roomCode,
    store: session.deps.store,
    retainDoc: session.deps.retainDoc,
    findProblem: session.deps.findProblem,
    complete,
    reserveLLMCall: session.deps.reserveLLMCall,
    llmLimiter: session.deps.llmLimiter,
    triggerConfig: session.deps.triggerConfig,
    evaluationIntervalMs: session.deps.evaluationIntervalMs,
    maxScorecards: session.deps.maxScorecards,
  });
  agent.observeRoom(saved.view);

  session.logger.info({
    event: "interviewer_enabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, saved.sync);
  session.io.to(session.roomCode).emit(SocketEvents.INTERVIEWER_STATE, agent.getStatePayload());
}

async function disableAgent(session: InterviewerSession): Promise<void> {
  const saved = await saveToggle(session, false);
  if (!saved) {
    return;
  }
  destroyAgent(session.roomCode);
  session.logger.info({
    event: "interviewer_disabled",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, saved.sync);
  session.io.to(session.roomCode).emit(SocketEvents.INTERVIEWER_STATE, {
    enabled: false,
    phase: "awaiting_approach",
    interventionsUsed: saved.view.interviewerInterventionsUsed,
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
    await enableAgent(session);
    return;
  }
  if (session.room.interviewerEnabled) {
    await disableAgent(session);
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
  const context: InterviewerContext = { io, socket, logger, deps };
  socket.on(SocketEvents.INTERVIEWER_TOGGLE, async (payload: unknown) => {
    const session = await createSession(context);
    if (session) {
      await handleToggle(session, payload);
    }
  });

  socket.on(SocketEvents.INTERVIEWER_USER_MESSAGE, async (payload: unknown) => {
    const session = await createSession(context);
    if (session) {
      await handleUserMessage(session, payload);
    }
  });

  socket.on(SocketEvents.INTERVIEWER_END, async () => {
    const session = await createSession(context);
    if (session) {
      await handleEnd(session);
    }
  });
}

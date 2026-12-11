import type { Problem } from "@codeshare/shared";
import {
  interviewerTogglePayloadSchema,
  interviewerUserMessageSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import type { OpenAICompleteOptions, OpenAIMessage } from "../clients/OpenAIClient.js";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { OperationLimiter } from "../lib/operationLimiter.js";
import { createHandlerSession } from "../lib/sessionFactory.js";
import type { Room } from "../models/Room.js";
import {
  destroyAgent,
  findAgent,
  getOrCreateAgent,
} from "../services/interviewer/agentRegistry.js";
import type { TriggerConfig } from "../services/interviewer/triggerEngine.js";

interface RoomLookup {
  getRoom(roomCode: string): Room | undefined;
}

export interface InterviewerHandlerDeps {
  roomLookup: RoomLookup;
  getDoc: (roomCode: string) => Y.Doc | undefined;
  openaiComplete?: (messages: OpenAIMessage[], options?: OpenAICompleteOptions) => Promise<string>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  reserveLLMCall: () => Promise<boolean>;
  llmLimiter?: OperationLimiter;
  enableInterviewer: boolean;
  triggerConfig?: Partial<TriggerConfig>;
  evaluationIntervalMs?: number;
  maxScorecards?: number;
}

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
    getDoc: session.deps.getDoc,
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

export function registerInterviewerHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: InterviewerHandlerDeps,
): void {
  socket.on(SocketEvents.INTERVIEWER_TOGGLE, (payload: unknown) => {
    const session = createSession(io, socket, logger, deps);
    if (!session) {
      return;
    }

    if (!deps.enableInterviewer) {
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

    if (parsed.data.enabled) {
      enableAgent(session);
      return;
    }
    if (session.room.interviewerEnabled) {
      disableAgent(session);
    }
  });

  socket.on(SocketEvents.INTERVIEWER_USER_MESSAGE, async (payload: unknown) => {
    const session = createSession(io, socket, logger, deps);
    if (!session?.room.interviewerEnabled) {
      return;
    }

    const parsed = interviewerUserMessageSchema.safeParse(payload);
    if (!parsed.success) {
      emitMessageEvent({ socket }, SocketEvents.INTERVIEWER_ERROR, "Invalid message.");
      return;
    }

    const agent = findAgent(session.roomCode);
    const user = session.room.users.find((candidate) => candidate.socketId === socket.id);
    if (!agent || !user) {
      return;
    }

    await agent.handleUserMessage(user.displayName, parsed.data.text);
  });

  socket.on(SocketEvents.INTERVIEWER_END, async () => {
    const session = createSession(io, socket, logger, deps);
    if (!session?.room.interviewerEnabled) {
      return;
    }

    if (!canControlInterviewer(session)) {
      emitMessageEvent(
        { socket },
        SocketEvents.INTERVIEWER_ERROR,
        "Only the interviewer can end the interview in interview mode.",
      );
      return;
    }

    await findAgent(session.roomCode)?.endInterview();
  });
}

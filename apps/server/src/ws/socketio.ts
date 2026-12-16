import { randomUUID } from "node:crypto";
import {
  boilerplateRepository,
  hintRepository,
  problemRepository,
  testCaseRepository,
} from "@codeshare/db";
import {
  type ConnectRefusalData,
  type EventRejectedPayload,
  formatRetryAfter,
  type Hint,
  JOIN_REJECTION_CODES,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import { Server, type Socket } from "socket.io";
import { registerEditorResetHandler } from "../handlers/editorResetHandler.js";
import { registerExecutionHandler } from "../handlers/executionHandler.js";
import { registerHintHandler } from "../handlers/hintHandler.js";
import { registerInterviewerHandler } from "../handlers/interviewerHandler.js";
import { registerProblemHandler } from "../handlers/problemHandler.js";
import { startRoomDeadlines } from "../handlers/roomDeadlines.js";
import { registerRoomHandler } from "../handlers/roomHandler.js";
import { registerSolutionHandler } from "../handlers/solutionHandler.js";
import { registerTestcaseHandler } from "../handlers/testcaseHandler.js";
import type { DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { MemoryDeadlineScheduler } from "../lib/deadlines/memoryDeadlineScheduler.js";
import { checkRateLimit, IpRateLimiter, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { roomCodeLogFields } from "../lib/logger.js";
import { extractClientIp, isOriginAllowed } from "../lib/networkSecurity.js";
import type { OperationLimiter } from "../lib/operationLimiter.js";
import { PendingWork } from "../lib/pendingWork.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import type { RoomDestroySource } from "../lib/roomClosures.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import { RoomTimers } from "../lib/roomTimers.js";
import {
  createAuthMiddleware,
  isLeavingRoom,
  ROOM_UNAVAILABLE_MESSAGE,
} from "../middleware/authMiddleware.js";
import { type InstanceIdentity, soloInstance } from "../models/connectionOwner.js";
import { MemoryRoomStore } from "../models/MemoryRoomStore.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { LapseListener } from "../models/redisRoomStore/instanceHeartbeat.js";
import type { AccessService } from "../services/AccessService.js";
import type { AgentConfig } from "../services/interviewer/agentDeps.js";
import {
  createInterviewers,
  type InterviewerBackend,
} from "../services/interviewer/createInterviewers.js";
import type { InterviewerSupervisor } from "../services/interviewer/InterviewerSupervisor.js";
import type { GenerationContext } from "../services/TestCaseGeneratorService.js";
import { registerCascade } from "../services/voice/cascade/route.js";
import { emptyRoomDocs, type RoomDocs } from "./roomDocs.js";

let activeIpRateLimiter: RateLimitConsumer | null = null;

interface Judge0Client {
  submit(
    source: string,
    timeLimitMs: number,
  ): Promise<{
    stdout: string | null;
    stderr: string | null;
    status: { id: number; description: string };
    time: string | null;
    memory: number | null;
  }>;
  // True while the breaker would refuse the call. Optional for test doubles.
  wouldReject?(): boolean;
}

export interface SocketIODeps {
  cascade?: boolean;
  roomStore?: RoomStore;
  // Not started yet. setupSocketIO starts it with the room deadline handlers.
  deadlines?: DeadlineScheduler;
  roomDocs?: RoomDocs;
  // Release retry timers for this instance; defaults to a fresh set.
  roomTimers?: RoomTimers;
  // Disconnect cleanup that shutdown waits for; defaults to a fresh set.
  disconnectWork?: PendingWork;
  /** Room destroys this instance sees. Each one cancels the room's deadlines and runner here. */
  onRoomDestroy?: RoomDestroySource;
  /** Rooms this instance removed. Each one deletes the interviewer's shared keys. */
  onRoomRemovedHere?: RoomDestroySource;
  /** This instance's heartbeat lapses. Each one makes interviewer runners re-check leases. */
  onHeartbeatLapse?: (listener: LapseListener) => () => void;
  // Defaults to a server with no peers.
  instance?: InstanceIdentity;
  judge0Client?: Judge0Client;
  dailyLimit?: number;
  groqClient?: {
    streamCompletion(
      messages: Array<{ role: "system" | "user"; content: string }>,
    ): AsyncGenerator<string>;
  };
  openaiComplete?: (
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    options?: {
      temperature?: number;
      maxTokens?: number;
      jsonSchema?: { name: string; schema: Record<string, unknown> };
    },
  ) => Promise<string>;
  enableInterviewer?: boolean;
  interviewerDailyLimit?: number;
  interviewerTriggerConfig?: {
    cooldownMs?: number;
    maxInterventions?: number;
    idleStallMs?: number;
    milestonePauseMs?: number;
  };
  interviewerEvaluationIntervalMs?: number;
  interviewerMaxScorecardsPerRoom?: number;
  findStoredHint?: (problemId: string, hintsUsed: number) => Promise<Hint | null>;
  rateLimits?: {
    wsConnectionsPerMinute?: number;
    joinAttemptsPerHour?: number;
    importsPerHour?: number;
    interviewerMessagesPerHour?: number;
    interviewerTogglesPerHour?: number;
  };
  ipRateLimiter?: RateLimitConsumer;
  operationLimiters?: {
    judge0?: OperationLimiter;
    imports?: OperationLimiter;
    llm?: OperationLimiter;
  };
  allowedOrigins?: string[];
  trustedProxyIps?: string[];
  trustedProxyHops?: number;
  maxCodeBytes?: number;
  judge0ExecPerHour?: number;
  enableProblemImport?: boolean;
  enableLLMHintFallback?: boolean;
  enableImportedProblemHints?: boolean;
  maxLLMPromptChars?: number;
  maxLLMHintChars?: number;
  maxLLMCallsPerRoom?: number;
  llmCallsPerHourPerIp?: number;
  llmDailyLimit?: number;
  hintConsentMs?: number;
  hintCooldownMs?: number;
  importsDailyLimit?: number;
  accessService?: AccessService;
  accessRevalidationIntervalMs?: number;
  importProblem?: (url: string) => Promise<{ id: string; sourceUrl: string | null }>;
  generateTestCases?: (ctx: GenerationContext) => Promise<void>;
  /** Interviewer state, lease and events; in-process when omitted. */
  interviewerBackend?: InterviewerBackend;
}

interface SocketIOConfig {
  // Every handler and the auth middleware read rooms from here.
  roomStore: RoomStore;
  deadlines: DeadlineScheduler;
  roomTimers: RoomTimers;
  disconnectWork: PendingWork;
  instance: InstanceIdentity;
  ipRateLimiter: RateLimitConsumer;
  wsConnectionsPerMinute: number;
  joinAttemptsPerHour: number;
  importsPerHour: number;
  interviewerMessagesPerHour: number;
  interviewerTogglesPerHour: number;
  allowedOrigins?: string[];
  trustedProxyIps: string[];
  trustedProxyHops: number;
  accessService?: AccessService;
  accessRevalidationIntervalMs: number;
  interviewers?: InterviewerSupervisor;
}

export interface SocketIOResources {
  /** Undefined when the interviewer can't run on this server. */
  interviewers?: InterviewerSupervisor;
}

export const SOCKET_IO_PATH = "/ws/socket";

/** Creates the unattached Socket.io server with production options. */
export function createSocketIOServer(options: {
  allowedOrigins: string[];
  maxEventBytes: number;
}): Server {
  return new Server({
    path: SOCKET_IO_PATH,
    cors: { origin: options.allowedOrigins, credentials: true },
    serveClient: false,
    // Long-polling needs every request of a session on one instance; Cloud Run doesn't route that way.
    transports: ["websocket"],
    pingTimeout: 20000,
    pingInterval: 25000,
    maxHttpBufferSize: options.maxEventBytes,
  });
}

/**
 * Configures the Socket.io server: connection middleware and event handlers.
 * The Server instance must already be created (attached or noServer mode).
 */
export function setupSocketIO(io: Server, logger: Logger, deps?: SocketIODeps): SocketIOResources {
  const resolved = resolveSocketIOConfig(logger, deps);
  const interviewers = createInterviewers({
    io,
    logger,
    roomStore: resolved.roomStore,
    agent: interviewerAgentConfig(deps),
    backend: deps?.interviewerBackend,
    rooms: {
      onRoomDestroy: deps?.onRoomDestroy,
      onRoomRemovedHere: deps?.onRoomRemovedHere,
      onHeartbeatLapse: deps?.onHeartbeatLapse,
    },
  });
  const config: SocketIOConfig = { ...resolved, interviewers };
  activeIpRateLimiter = config.ipRateLimiter;
  startRoomDeadlines({
    io,
    store: config.roomStore,
    logger,
    deadlines: config.deadlines,
    onRoomDestroy: deps?.onRoomDestroy,
  });

  io.use(createHandshakeMiddleware(logger, config));

  const authMiddleware = createAuthMiddleware(config.roomStore, {
    logger,
    instanceId: config.instance.id,
  });

  io.on("connection", (socket) => {
    logger.info(
      {
        event: "socket_connected",
        socket_id: socket.id,
        ...roomCodeLogFields(socket.data.roomCode as string),
      },
      "Socket connected",
    );

    const cleanupAccessRevalidation = registerAccessRevalidation(socket, logger, config);
    socket.on("disconnect", cleanupAccessRevalidation);
    socket.use(createAccessEventMiddleware(logger, config)(socket));
    socket.use(authMiddleware(socket));
    if (deps?.cascade)
      registerCascade(socket, {
        roomStore: config.roomStore,
        allowed: config.allowedOrigins ?? [],
      });
    registerSocketHandlers(io, socket, logger, deps, config);
  });
  return { interviewers };
}

export async function resetSocketIORateLimits(): Promise<void> {
  await activeIpRateLimiter?.clear?.();
}

function resolveSocketIOConfig(logger: Logger, deps?: SocketIODeps): SocketIOConfig {
  return {
    roomStore: deps?.roomStore ?? new MemoryRoomStore(),
    deadlines: deps?.deadlines ?? new MemoryDeadlineScheduler({ logger }),
    roomTimers: deps?.roomTimers ?? new RoomTimers(),
    disconnectWork: deps?.disconnectWork ?? new PendingWork(),
    instance: deps?.instance ?? soloInstance(randomUUID()),
    ipRateLimiter: deps?.ipRateLimiter ?? new IpRateLimiter(),
    wsConnectionsPerMinute: deps?.rateLimits?.wsConnectionsPerMinute ?? 20,
    joinAttemptsPerHour: deps?.rateLimits?.joinAttemptsPerHour ?? 30,
    importsPerHour: deps?.rateLimits?.importsPerHour ?? 10,
    interviewerMessagesPerHour: deps?.rateLimits?.interviewerMessagesPerHour ?? 30,
    interviewerTogglesPerHour: deps?.rateLimits?.interviewerTogglesPerHour ?? 10,
    allowedOrigins: deps?.allowedOrigins,
    trustedProxyIps: deps?.trustedProxyIps ?? [],
    trustedProxyHops: deps?.trustedProxyHops ?? 0,
    accessService: deps?.accessService,
    accessRevalidationIntervalMs: deps?.accessRevalidationIntervalMs ?? 15_000,
  };
}

interface ConnectionLimitCheck {
  socket: Socket;
  logger: Logger;
  config: SocketIOConfig;
  roomCode: string;
  clientIp: string;
}

function handshakeError(message: string, data: ConnectRefusalData = { code: "unavailable" }) {
  return Object.assign(new Error(message), { data });
}

/** Returns the handshake error when the connection is rate limited or the limiter fails. */
async function connectionLimitError(check: ConnectionLimitCheck): Promise<Error | null> {
  const logContext = {
    socket_id: check.socket.id,
    ...roomCodeLogFields(check.roomCode),
    client_ip: check.clientIp,
  };
  const result = await checkRateLimit({
    limiter: check.config.ipRateLimiter,
    bucket: "ws-connect",
    key: check.clientIp,
    limit: check.config.wsConnectionsPerMinute,
    windowMs: 60_000,
    logger: check.logger,
    logContext,
  });
  if (!result) {
    return handshakeError("Connections are unavailable right now. Try again shortly.");
  }
  if (result.allowed) {
    return null;
  }

  check.logger.warn(
    {
      event: "socket_handshake_rejected",
      ...logContext,
      retry_after_seconds: result.retryAfterSeconds,
      reason: "rate_limited",
    },
    "Socket handshake rejected: rate limited",
  );
  return handshakeError(
    `Too many websocket connections. ${formatRetryAfter(result.retryAfterSeconds)}`,
    { code: "rate_limited", retryAfterSeconds: result.retryAfterSeconds },
  );
}

function createHandshakeMiddleware(logger: Logger, config: SocketIOConfig) {
  return async (socket: Socket, next: (err?: Error) => void) => {
    if (config.accessService) {
      const validation = await config.accessService
        .validateCookie(socket.handshake.headers.cookie)
        .catch(() => ({ allowed: false as const, reason: "service_unavailable" }));
      if (!validation.allowed) {
        logger.warn(
          {
            event: "socket_handshake_rejected",
            socket_id: socket.id,
            origin: socket.handshake.headers.origin,
            reason: "private_access_required",
            access_reason: validation.reason,
          },
          "Socket handshake rejected: private access required",
        );
        return next(
          validation.reason === "service_unavailable"
            ? handshakeError("Unable to verify access.")
            : handshakeError("Access required", { code: "access_required" }),
        );
      }
      socket.data.accessCookie = socket.handshake.headers.cookie;
    }

    const roomCode = socket.handshake.query.roomCode;
    if (!roomCode || typeof roomCode !== "string") {
      logger.warn(
        {
          event: "socket_handshake_rejected",
          socket_id: socket.id,
          ...roomCodeLogFields(typeof roomCode === "string" ? roomCode : undefined),
          origin: socket.handshake.headers.origin,
          reason: "missing_room_code",
        },
        "Socket handshake rejected: missing roomCode",
      );
      return next(handshakeError("Missing required roomCode query parameter"));
    }

    const origin = socket.handshake.headers.origin;
    if (
      config.allowedOrigins !== undefined &&
      !isOriginAllowed({
        origin,
        allowedOrigins: config.allowedOrigins,
        host: socket.handshake.headers.host,
        forwardedProto: socket.handshake.headers["x-forwarded-proto"],
      })
    ) {
      logger.warn(
        {
          event: "socket_handshake_rejected",
          socket_id: socket.id,
          ...roomCodeLogFields(roomCode),
          origin,
          allowedOrigins: config.allowedOrigins,
          reason: "origin_not_allowed",
        },
        "Socket handshake rejected: origin not allowed",
      );
      return next(handshakeError("Origin not allowed"));
    }

    const clientIp = extractClientIp({
      remoteAddress: socket.request.socket.remoteAddress ?? socket.handshake.address,
      forwardedForHeader: socket.handshake.headers["x-forwarded-for"],
      trustedProxyIps: config.trustedProxyIps,
      trustedProxyHops: config.trustedProxyHops,
    });
    const limitError = await connectionLimitError({ socket, logger, config, roomCode, clientIp });
    if (limitError) {
      return next(limitError);
    }

    socket.data.roomCode = normalizeRoomCode(roomCode);
    socket.data.clientIp = clientIp;
    logger.debug(
      {
        event: "socket_handshake_accepted",
        socket_id: socket.id,
        ...roomCodeLogFields(socket.data.roomCode as string),
        origin,
        client_ip: clientIp,
      },
      "Socket handshake accepted",
    );
    next();
  };
}

function createAccessEventMiddleware(logger: Logger, config: SocketIOConfig) {
  return (socket: Socket) => {
    return async (event: [string, ...unknown[]], next: (err?: Error) => void): Promise<void> => {
      if (!config.accessService) return next();
      const name = event[0];
      const dropped = () => name !== SocketEvents.ROOM_LEAVE && isLeavingRoom(socket);
      if (dropped()) return next(new Error("silent"));
      const decision = await validateSocketAccess(socket, logger, config);
      if (dropped()) return next(new Error("silent"));
      if (decision === "allowed") return next();
      if (decision === "unavailable") {
        if (name === SocketEvents.ROOM_LEAVE) {
          const ack = event.at(-1);
          if (typeof ack === "function") ack({ ok: false });
        } else {
          socket.emit(SocketEvents.EVENT_REJECTED, {
            event: name,
            reason: ROOM_UNAVAILABLE_MESSAGE,
            ...(name === SocketEvents.USER_JOIN
              ? { code: JOIN_REJECTION_CODES.JOIN_UNAVAILABLE }
              : {}),
          } satisfies EventRejectedPayload);
        }
      }
      next(new Error("silent"));
    };
  };
}

function registerAccessRevalidation(socket: Socket, logger: Logger, config: SocketIOConfig) {
  if (!config.accessService) {
    return () => {};
  }

  const interval = setInterval(() => {
    if (!socket.connected) return;
    void validateSocketAccess(socket, logger, config);
  }, config.accessRevalidationIntervalMs);
  interval.unref();

  return () => clearInterval(interval);
}

async function validateSocketAccess(
  socket: Socket,
  logger: Logger,
  config: SocketIOConfig,
): Promise<"allowed" | "unavailable" | "denied"> {
  const validation = await config.accessService
    ?.validateCookie(socket.data.accessCookie as string | undefined)
    .catch(() => ({ allowed: false as const, reason: "service_unavailable" }));
  if (validation?.allowed) {
    return "allowed";
  }
  if (!validation || validation.reason === "service_unavailable") {
    logger.warn(
      { event: "socket_access_check_unavailable", socket_id: socket.id },
      "Unable to verify access",
    );
    return "unavailable";
  }
  const reason = validation.reason;
  logger.warn(
    {
      event: "socket_access_revalidation_failed",
      socket_id: socket.id,
      ...roomCodeLogFields(socket.data.roomCode as string | undefined),
      reason,
    },
    "Socket access revalidation failed",
  );
  socket.emit(SocketEvents.ACCESS_REQUIRED, { reason });
  setTimeout(() => socket.disconnect(true), 0);
  return "denied";
}

function registerSocketHandlers(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: SocketIODeps | undefined,
  config: SocketIOConfig,
): void {
  registerRoomHandler(io, socket, logger, config.roomStore, {
    ipRateLimiter: config.ipRateLimiter,
    joinAttemptsPerHour: config.joinAttemptsPerHour,
    deadlines: config.deadlines,
    timers: config.roomTimers,
    instance: config.instance,
    disconnectWork: config.disconnectWork,
    // Import is handled only where the problem handler runs, which needs the room docs.
    isImportEnabled: Boolean(deps?.roomDocs) && (deps?.enableProblemImport ?? true),
    interviewerStore: config.interviewers,
    hintConsentMs: deps?.hintConsentMs,
  });

  if (deps?.roomDocs) {
    registerProblemHandler(io, socket, logger, config.roomStore, deps.roomDocs, {
      ipRateLimiter: config.ipRateLimiter,
      importsPerHour: config.importsPerHour,
      enableProblemImport: deps.enableProblemImport ?? true,
      importsDailyLimit: deps.importsDailyLimit ?? 50,
      importProblem: deps.importProblem,
      generateTestCases: deps.generateTestCases,
      importLimiter: deps.operationLimiters?.imports,
      deadlines: config.deadlines,
    });
    registerEditorResetHandler(io, socket, logger, {
      roomStore: config.roomStore,
      roomDocs: deps.roomDocs,
      ipRateLimiter: config.ipRateLimiter,
    });
  }

  registerTestcaseHandler(
    io,
    socket,
    logger,
    config.roomStore,
    (problemId, language) => boilerplateRepository.findByProblemAndLanguage(problemId, language),
    config.interviewers,
  );
  registerHintHandler(io, socket, logger, {
    store: config.roomStore,
    deadlines: config.deadlines,
    loadDoc: (deps?.roomDocs ?? emptyRoomDocs).loadDoc,
    groqClient: deps?.groqClient,
    enableLLMHintFallback: deps?.enableLLMHintFallback ?? true,
    enableImportedProblemHints: deps?.enableImportedProblemHints ?? true,
    maxLLMPromptChars: deps?.maxLLMPromptChars ?? 12_000,
    maxLLMHintChars: deps?.maxLLMHintChars ?? 1_500,
    maxLLMCallsPerRoom: deps?.maxLLMCallsPerRoom ?? 15,
    hintConsentMs: deps?.hintConsentMs,
    hintCooldownMs: deps?.hintCooldownMs,
    disconnectWork: config.disconnectWork,
    ipRateLimiter: config.ipRateLimiter,
    llmCallsPerHourPerIp: deps?.llmCallsPerHourPerIp,
    llmDailyLimit: deps?.llmDailyLimit,
    llmLimiter: deps?.operationLimiters?.llm,
    findStoredHint:
      deps?.findStoredHint ??
      (async (problemId, hintsUsed) => {
        const hints = await hintRepository.findByProblemId(problemId);
        return hints[hintsUsed] ?? null;
      }),
    findProblem: (problemId) => problemRepository.findById(problemId),
  });
  registerSolutionHandler(io, socket, logger, {
    roomStore: config.roomStore,
    findProblem: (problemId) => problemRepository.findById(problemId),
  });

  registerInterviewerHandler(io, socket, logger, {
    roomStore: config.roomStore,
    interviewers: config.interviewers,
    enableInterviewer: deps?.enableInterviewer ?? false,
    ipRateLimiter: config.ipRateLimiter,
    messagesPerHourPerIp: config.interviewerMessagesPerHour,
    togglesPerHourPerIp: config.interviewerTogglesPerHour,
  });

  if (!deps?.judge0Client || !deps.roomDocs) {
    return;
  }

  registerExecutionHandler(io, socket, logger, {
    roomStore: config.roomStore,
    loadDoc: deps.roomDocs.loadDoc,
    judge0Client: deps.judge0Client,
    dailyLimit: deps.dailyLimit ?? 100,
    ipRateLimiter: config.ipRateLimiter,
    judge0ExecPerHour: deps.judge0ExecPerHour,
    findVisible: (problemId) => testCaseRepository.findVisible(problemId),
    findByProblemId: (problemId) => testCaseRepository.findByProblemId(problemId),
    findBoilerplate: (problemId, language) =>
      boilerplateRepository.findByProblemAndLanguage(problemId, language),
    findProblem: (problemId) => problemRepository.findById(problemId),
    maxCodeBytes: deps.maxCodeBytes ?? 65_536,
    operationLimiter: deps.operationLimiters?.judge0,
    interviewers: config.interviewers,
  });
}

function interviewerAgentConfig(deps?: SocketIODeps): AgentConfig | undefined {
  if (!deps?.enableInterviewer || !deps.openaiComplete) return undefined;
  return {
    retainDoc: (deps.roomDocs ?? emptyRoomDocs).retainDoc,
    findProblem: (problemId) => problemRepository.findById(problemId),
    complete: deps.openaiComplete,
    reserveLLMCall: () => globalCounters.reserveLLMCall(deps.interviewerDailyLimit ?? 300),
    llmLimiter: deps.operationLimiters?.llm,
    triggerConfig: deps.interviewerTriggerConfig,
    evaluationIntervalMs: deps.interviewerEvaluationIntervalMs,
    maxScorecards: deps.interviewerMaxScorecardsPerRoom,
  };
}

import type http from "node:http";
import { testCaseRepository } from "@codeshare/db";
import type { Logger } from "pino";
import type { Server as SocketIOServer } from "socket.io";
import type { WebSocketServer } from "ws";
import { createGroqClient } from "./clients/GroqClient.js";
import { createJudge0Client } from "./clients/Judge0Client.js";
import { createOpenAIClient, type OpenAIClient } from "./clients/OpenAIClient.js";
import type { Config } from "./config.js";
import type { CircuitState } from "./lib/circuitBreaker.js";
import { createCircuitStateLogger } from "./lib/circuitStateLog.js";
import type { DeadlineScheduler } from "./lib/deadlines/deadline.js";
import type { RateLimitConsumer } from "./lib/ipRateLimiter.js";
import { LocalRooms } from "./lib/localRooms.js";
import { roomCodeLogFields } from "./lib/logger.js";
import type { OperationLimiter } from "./lib/operationLimiter.js";
import type { PendingWork } from "./lib/pendingWork.js";
import type { RedisClients } from "./lib/redis/clients.js";
import { attachRedisAdapter } from "./lib/redis/socketIoAdapter.js";
import type { RoomDestroySource } from "./lib/roomClosures.js";
import type { RoomTimers } from "./lib/roomTimers.js";
import type { RunnerAccessRecorder } from "./lib/runnerAccess.js";
import type { InstanceIdentity } from "./models/connectionOwner.js";
import type { RoomStore } from "./models/RoomStore.js";
import type { LapseListener } from "./models/redisRoomStore/instanceHeartbeat.js";
import type { AccessService } from "./services/AccessService.js";
import type { InterviewerBackend } from "./services/interviewer/createInterviewers.js";
import type { InterviewerSupervisor } from "./services/interviewer/InterviewerSupervisor.js";
import { createScraperService } from "./services/ScraperService.js";
import { createTestCaseGeneratorService } from "./services/TestCaseGeneratorService.js";
import { phonicRoute } from "./services/voice/phonic/route.js";
import { reconnectLocalClients } from "./ws/reconnectLocalClients.js";
import { closeRoomSockets } from "./ws/roomClosedSockets.js";
import { createSocketIOServer, SOCKET_IO_PATH, setupSocketIO } from "./ws/socketio.js";
import { registerUpgradeHandler } from "./ws/upgrade.js";
import { setupYjsServer } from "./ws/yjs.js";
import type { YjsDocRegistry } from "./ws/yjsDocRegistry.js";

export interface ServerResources {
  io: SocketIOServer;
  wss: WebSocketServer;
  yjsDocs: Pick<YjsDocRegistry, "docCount" | "close">;
  judge0Client: ReturnType<typeof createJudge0Client>;
  groqClient?: { getCircuitState(): CircuitState };
  openaiClient?: OpenAIClient;
  /** Rooms this instance holds sockets or editor connections for. */
  localRooms: LocalRooms;
  interviewers?: InterviewerSupervisor;
}

export interface ServerRuntimeDeps {
  runnerAccess?: RunnerAccessRecorder;
  roomStore: RoomStore;
  /** Not started yet. Started with the room deadline handlers. */
  deadlines: DeadlineScheduler;
  roomTimers: RoomTimers;
  /** Disconnect cleanup that shutdown waits for before the stores close. */
  disconnectWork?: PendingWork;
  instance: InstanceIdentity;
  /** Destroyed rooms; each one closes its sockets and frees its doc here. */
  onRoomDestroy: RoomDestroySource;
  /** Rooms this instance removed; each one deletes the interviewer's shared keys. */
  onRoomRemovedHere: RoomDestroySource;
  /** Heartbeat lapses; local clients reconnect and interviewer runners re-check leases. */
  onHeartbeatLapse?: (listener: LapseListener) => () => void;
  /** Interviewer state, lease and events, of the room store's kind. In-process when omitted. */
  interviewerBackend?: InterviewerBackend;
  ipRateLimiter?: RateLimitConsumer;
  operationLimiters?: {
    judge0?: OperationLimiter;
    imports?: OperationLimiter;
    llm?: OperationLimiter;
  };
  /** Set when STATE_STORE=redis, so room emits reach every instance. */
  redis?: { clients: RedisClients; keyPrefix: string };
}

/**
 * Sets up the HTTP upgrade routing for dual WebSocket channels.
 * Creates Socket.io + y-websocket servers, attaches to the HTTP server,
 * and routes upgrades by path.
 */
export async function setupUpgradeRouting(
  httpServer: http.Server,
  config: Config,
  logger: Logger,
  accessService: AccessService | undefined,
  runtimeDeps: ServerRuntimeDeps,
): Promise<ServerResources> {
  const io = createSocketIOServer({
    allowedOrigins: config.ALLOWED_ORIGINS,
    maxEventBytes: config.MAX_SOCKET_EVENT_BYTES,
  });
  // Swapping the adapter drops room membership, so do it before any socket connects.
  if (runtimeDeps.redis) {
    await attachRedisAdapter(io, { ...runtimeDeps.redis, logger });
  }
  io.attach(httpServer, { path: SOCKET_IO_PATH });
  runtimeDeps.onRoomDestroy((roomCode) => closeRoomSockets(io, roomCode));

  const { wss, docs, registry } = setupYjsServer(logger, {
    roomStore: runtimeDeps.roomStore,
    maxMessageBytes: config.MAX_YJS_MESSAGE_BYTES,
    maxDocBytes: config.MAX_YJS_DOC_BYTES,
    accessService,
    accessRevalidationIntervalMs: config.ACCESS_REVALIDATION_INTERVAL_MS,
    redis: runtimeDeps.redis && {
      ...runtimeDeps.redis,
      // Same backstop as a room's key: 2 idle periods plus one sweep.
      snapshotTtlMs: 2 * config.ROOM_IDLE_TTL_MS + config.ROOM_SWEEP_INTERVAL_MS,
    },
    onRoomDestroy: runtimeDeps.onRoomDestroy,
  });
  runtimeDeps.onHeartbeatLapse?.((gapMs) => reconnectLocalClients({ io, wss, logger }, gapMs));
  const localRooms = new LocalRooms({
    socketRooms: () => io.of("/").adapter.rooms,
    editorRooms: () => registry.roomsWithConnections(),
  });
  const judge0Client = createJudge0Client(config, {
    runnerAccess: runtimeDeps.runnerAccess,
    onCircuitStateChange: createCircuitStateLogger(logger, "judge0"),
  });
  const groqClient = config.GROQ_API_KEY
    ? createGroqClient(config, { onCircuitStateChange: createCircuitStateLogger(logger, "groq") })
    : undefined;
  const openaiClient = config.OPENAI_API_KEY
    ? createOpenAIClient(config, {
        onCircuitStateChange: createCircuitStateLogger(logger, "openai"),
      })
    : undefined;
  const scraperService = createScraperService({
    graphQlUrl: config.LEETCODE_GRAPHQL_URL,
  });

  const testCaseGenerator =
    groqClient && config.ENABLE_LLM_TEST_GENERATION
      ? createTestCaseGeneratorService({
          groqComplete: (msgs, opts) => groqClient.complete(msgs, opts),
          countHidden: (problemId) => testCaseRepository.countHidden(problemId),
          maxOrderIndex: (problemId) => testCaseRepository.maxOrderIndex(problemId),
          createMany: (cases) => testCaseRepository.createMany(cases),
          logger,
          maxCases: config.LLM_TEST_GENERATION_MAX_CASES,
          genTemperature: config.LLM_TEST_GEN_TEMPERATURE,
          genMaxTokens: config.LLM_TEST_GEN_MAX_TOKENS,
          verifyTemperature: config.LLM_VERIFY_TEMPERATURE,
          verifyMaxTokens: config.LLM_VERIFY_MAX_TOKENS,
        })
      : undefined;

  const { interviewers } = setupSocketIO(io, logger, {
    roomStore: runtimeDeps.roomStore,
    deadlines: runtimeDeps.deadlines,
    interviewerBackend: runtimeDeps.interviewerBackend,
    roomDocs: docs,
    roomTimers: runtimeDeps.roomTimers,
    disconnectWork: runtimeDeps.disconnectWork,
    onRoomDestroy: runtimeDeps.onRoomDestroy,
    onRoomRemovedHere: runtimeDeps.onRoomRemovedHere,
    onHeartbeatLapse: runtimeDeps.onHeartbeatLapse,
    instance: runtimeDeps.instance,
    judge0Client,
    dailyLimit: config.JUDGE0_DAILY_LIMIT,
    groqClient,
    rateLimits: {
      wsConnectionsPerMinute: config.RATE_LIMIT_WS_CONNECT,
      joinAttemptsPerHour: config.RATE_LIMIT_JOIN,
      importsPerHour: config.RATE_LIMIT_IMPORT,
      interviewerMessagesPerHour: config.RATE_LIMIT_INTERVIEWER_MESSAGE,
      interviewerTogglesPerHour: config.RATE_LIMIT_INTERVIEWER_TOGGLE,
    },
    ipRateLimiter: runtimeDeps.ipRateLimiter,
    operationLimiters: runtimeDeps.operationLimiters,
    allowedOrigins: config.ALLOWED_ORIGINS,
    trustedProxyIps: config.TRUSTED_PROXY_IPS,
    trustedProxyHops: config.TRUSTED_PROXY_HOPS,
    maxCodeBytes: config.MAX_CODE_BYTES,
    judge0ExecPerHour: config.JUDGE0_EXEC_PER_HOUR_PER_IP,
    enableProblemImport: config.ENABLE_PROBLEM_IMPORT,
    enableLLMHintFallback: config.ENABLE_LLM_HINT_FALLBACK,
    enableImportedProblemHints: config.ENABLE_IMPORTED_PROBLEM_HINTS,
    maxLLMPromptChars: config.MAX_LLM_PROMPT_CHARS,
    maxLLMHintChars: config.MAX_LLM_HINT_CHARS,
    maxLLMCallsPerRoom: config.MAX_LLM_CALLS_PER_ROOM,
    llmCallsPerHourPerIp: config.LLM_CALLS_PER_HOUR_PER_IP,
    llmDailyLimit: config.LLM_DAILY_LIMIT,
    hintConsentMs: config.ROOM_HINT_CONSENT_MS,
    hintCooldownMs: config.ROOM_HINT_COOLDOWN_MS,
    importsDailyLimit: config.IMPORTS_DAILY_LIMIT,
    accessService,
    accessRevalidationIntervalMs: config.ACCESS_REVALIDATION_INTERVAL_MS,
    openaiComplete: openaiClient
      ? (messages, options) => openaiClient.complete(messages, options)
      : undefined,
    enableInterviewer: config.ENABLE_INTERVIEWER && openaiClient !== undefined,
    interviewerDailyLimit: config.INTERVIEWER_DAILY_LLM_LIMIT,
    interviewerTriggerConfig: {
      cooldownMs: config.INTERVIEWER_COOLDOWN_MS,
      maxInterventions: config.INTERVIEWER_MAX_INTERVENTIONS,
      idleStallMs: config.INTERVIEWER_IDLE_STALL_MS,
      milestonePauseMs: config.INTERVIEWER_MILESTONE_PAUSE_MS,
    },
    interviewerMaxScorecardsPerRoom: config.INTERVIEWER_MAX_SCORECARDS_PER_ROOM,
    importProblem: (url) => scraperService.importFromUrl(url),
    generateTestCases: testCaseGenerator
      ? (ctx) => {
          if (!runtimeDeps.operationLimiters?.llm) {
            return testCaseGenerator.generateForProblem(ctx);
          }
          return runtimeDeps.operationLimiters.llm.run(() =>
            testCaseGenerator.generateForProblem(ctx),
          );
        }
      : undefined,
  });

  // Replace Socket.io's default upgrade listener with our unified router
  httpServer.removeAllListeners("upgrade");
  registerUpgradeHandler(httpServer, {
    phonic:
      (config.NODE_ENV === "development" || config.NODE_ENV === "test") &&
      config.STATE_STORE === "memory"
        ? phonicRoute({ io, store: runtimeDeps.roomStore, origins: config.ALLOWED_ORIGINS })
        : undefined,
    yjsWss: wss,
    io,
    logger,
    roomStore: runtimeDeps.roomStore,
    accessService,
    allowedOrigins: config.ALLOWED_ORIGINS,
  });

  logger.info(
    {
      event: "websocket_upgrade_routing_configured",
      socketio_path: "/ws/socket",
      yjs_path: "/ws/yjs",
      ...roomCodeLogFields(undefined),
    },
    "WebSocket upgrade routing configured",
  );

  return {
    io,
    wss,
    yjsDocs: registry,
    judge0Client,
    groqClient,
    openaiClient,
    localRooms,
    interviewers,
  };
}

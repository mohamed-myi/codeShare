import { randomUUID } from "node:crypto";
import { accessRepository, metricsRepository, pool } from "@codeshare/db";
import type { StatusDependency } from "@codeshare/shared";
import type { FastifyBaseLogger } from "fastify";
import Fastify from "fastify";
import type { Logger } from "pino";
import { type Config, loadConfig } from "./config.js";
import { createGracefulShutdown, registerProcessErrorHandlers } from "./lib/gracefulShutdown.js";
import { IpRateLimiter } from "./lib/ipRateLimiter.js";
import { createLogger } from "./lib/logger.js";
import { registerProcessGauges } from "./lib/metrics/appMetrics.js";
import { metricsRegistry } from "./lib/metrics/registry.js";
import { createMetricsSampler } from "./lib/metrics/sampler.js";
import { OperationLimiter } from "./lib/operationLimiter.js";
import { PendingWork } from "./lib/pendingWork.js";
import { globalCounters } from "./lib/rateLimitCounters.js";
import {
  connectRedisClients,
  type RedisClients,
  redisErrorLogFields,
} from "./lib/redis/clients.js";
import { announceReleasedUsers } from "./lib/releasedUsers.js";
import { createReliabilityStore } from "./lib/reliabilityStore.js";
import { createRoomBus } from "./lib/roomBus.js";
import { createRoomRuntime } from "./lib/roomRuntime.js";
import { startRoomUpkeep } from "./lib/roomUpkeep.js";
import { roomKeyTtlMs } from "./models/createRoomStore.js";
import { registerCors } from "./plugins/cors.js";
import { registerPrivateAccessProtection } from "./plugins/privateAccess.js";
import { registerRateLimit } from "./plugins/rateLimit.js";
import { registerRequestLogging } from "./plugins/requestLogging.js";
import { registerSecurityHeaders } from "./plugins/securityHeaders.js";
import { registerStaticAssets, resolveDefaultStaticAssetDir } from "./plugins/staticAssets.js";
import { accessRoutes } from "./routes/access.js";
import { devLogRoutes } from "./routes/devLogs.js";
import { healthRoutes } from "./routes/health.js";
import { problemRoutes } from "./routes/problems.js";
import { roomRoutes } from "./routes/rooms.js";
import { statusRoutes } from "./routes/status.js";
import { testRoutes } from "./routes/test.js";
import { setupUpgradeRouting } from "./server.js";
import { createAccessService } from "./services/AccessService.js";
import { createInterviewerBackend } from "./services/interviewer/createInterviewers.js";

async function connectStateStoreRedis(
  config: Config,
  logger: Logger,
): Promise<RedisClients | undefined> {
  if (config.STATE_STORE !== "redis") return undefined;
  if (!config.REDIS_URL) throw new Error("REDIS_URL is required when STATE_STORE=redis");
  try {
    return await connectRedisClients({
      url: config.REDIS_URL,
      connectTimeoutMs: config.REDIS_CONNECT_TIMEOUT_MS,
      logger,
    });
  } catch (error) {
    logger.fatal(
      { event: "bootstrap_redis_unavailable", ...redisErrorLogFields(error) },
      "Redis is unavailable at startup",
    );
    process.exit(1);
  }
}

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, { appVersion: config.APP_VERSION });
const redisClients = await connectStateStoreRedis(config, logger);
const keyPrefix = config.REDIS_KEY_PREFIX;
const reliabilityStore = createReliabilityStore(
  redisClients
    ? {
        kind: "redis",
        client: redisClients.command,
        keyPrefix,
        commandTimeoutMs: redisClients.commandTimeoutMs,
      }
    : { kind: "memory", logger },
);
globalCounters.configure(reliabilityStore);
const roomBus = createRoomBus(
  redisClients
    ? { kind: "redis", clients: redisClients, keyPrefix, logger }
    : { kind: "memory", keyPrefix, logger },
);
const instanceId = randomUUID();
const rooms = createRoomRuntime({ config, logger, bus: roomBus, instanceId, redis: redisClients });
const roomStore = rooms.store;
await rooms.closures.listen();
// Peers judge this instance by its heartbeat, so it beats before any socket arrives.
if (rooms.heartbeat && !(await rooms.heartbeat.start())) {
  logger.warn(
    { event: "instance_heartbeat_not_ready" },
    "First heartbeat failed; not ready until a beat lands",
  );
}
// Started by setupSocketIO with a handler for every deadline kind.
const deadlineScheduler = rooms.deadlines;
// The interviewer's state and events follow the room store's kind.
const interviewerBackend = createInterviewerBackend(
  { roomStoreKind: config.STATE_STORE },
  {
    logger,
    redis: redisClients && {
      client: redisClients.command,
      commandTimeoutMs: redisClients.commandTimeoutMs,
      keyPrefix,
      stateTtlMs: roomKeyTtlMs(config),
      bus: roomBus,
    },
  },
);

const ipRateLimiter = new IpRateLimiter(reliabilityStore);
const operationLimiters = {
  judge0: new OperationLimiter({
    name: "judge0",
    maxInFlight: config.JUDGE0_MAX_IN_FLIGHT,
    maxQueue: config.JUDGE0_MAX_QUEUE,
  }),
  imports: new OperationLimiter({
    name: "imports",
    maxInFlight: config.IMPORT_MAX_IN_FLIGHT,
    maxQueue: config.IMPORT_MAX_QUEUE,
  }),
  llm: new OperationLimiter({
    name: "llm",
    maxInFlight: config.LLM_MAX_IN_FLIGHT,
    maxQueue: config.LLM_MAX_QUEUE,
  }),
};

const app = Fastify({
  disableRequestLogging: true,
  loggerInstance: logger as FastifyBaseLogger,
});

await registerCors(app, config);
await registerRateLimit(app, { config, limiter: ipRateLimiter });
await registerRequestLogging(app, config);
await registerSecurityHeaders(app, config);

let resources: import("./server.js").ServerResources | null = null;
let shutdownState: ReturnType<typeof createGracefulShutdown> | null = null;
const disconnectWork = new PendingWork();
const stopRoomUpkeep = startRoomUpkeep({
  rooms,
  config,
  logger,
  getIo: () => resources?.io,
  heldRooms: () => resources?.localRooms.held() ?? [],
});

const serverStartedAt = new Date();
const disposeProcessGauges = registerProcessGauges({
  // Rooms held here, so the sum across instances in the status history stays right.
  getActiveRooms: () => resources?.localRooms.held().length ?? 0,
  getSocketConnections: () => resources?.io.engine.clientsCount ?? 0,
  getYjsConnections: () => resources?.yjsDocs.docCount() ?? 0,
});

const metricsSampler = createMetricsSampler({
  registry: metricsRegistry,
  intervalMs: config.METRICS_FLUSH_INTERVAL_MS,
  persist: async (bucket) => {
    await metricsRepository.insertBucket(bucket, instanceId);
    await metricsRepository.pruneOlderThan(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  },
  onPersistError: (error) => {
    logger.warn(
      { event: "metrics_persist_failed", err: error },
      "Failed to persist metrics bucket",
    );
  },
});
try {
  metricsSampler.seedHistory(
    await metricsRepository.loadSince(new Date(Date.now() - 24 * 60 * 60 * 1000)),
  );
} catch (error) {
  logger.warn(
    { event: "metrics_history_load_failed", err: error },
    "Starting with empty metrics history",
  );
}
metricsSampler.start();

function collectDependencyStates(): StatusDependency[] {
  const states: StatusDependency[] = [];
  const judge0State = resources?.judge0Client.getCircuitState();
  if (judge0State) {
    states.push({ name: "judge0", circuitState: judge0State, available: judge0State !== "open" });
  }
  const groqState = resources?.groqClient?.getCircuitState();
  if (groqState) {
    states.push({ name: "groq", circuitState: groqState, available: groqState !== "open" });
  }
  const openaiState = resources?.openaiClient?.getCircuitState();
  if (openaiState) {
    states.push({ name: "openai", circuitState: openaiState, available: openaiState !== "open" });
  }
  return states;
}

const accessService = config.ENABLE_PRIVATE_ACCESS
  ? createAccessService({
      store: accessRepository,
      cookieName: config.ACCESS_COOKIE_NAME,
      sessionSecret: config.ACCESS_SESSION_SECRET ?? "",
      sessionTtlDays: config.ACCESS_SESSION_TTL_DAYS,
      secureCookies: config.NODE_ENV === "production",
    })
  : undefined;
await app.register(healthRoutes, {
  deps: {
    getRoomCapacity: async () => ({
      activeRooms: await roomStore.count(),
      maxActiveRooms: config.MAX_ACTIVE_ROOMS,
    }),
    getJudge0State: () => resources?.judge0Client.getCircuitState(),
    getGroqState: () => resources?.groqClient?.getCircuitState(),
    getReliabilityStoreHealth: () => reliabilityStore.health(),
    getDailyUsage: () => reliabilityStore.getUsageSnapshot(),
    getYjsDocCount: () => resources?.yjsDocs.docCount() ?? 0,
    getSocketCount: () => resources?.io.engine.clientsCount ?? 0,
    getOperationLimiterSnapshots: () =>
      Object.values(operationLimiters).map((limiter) => limiter.snapshot()),
    isShuttingDown: () => shutdownState?.isShuttingDown() ?? false,
    isInstanceBeating: () => rooms.instance.isBeating(),
  },
});
await app.register(statusRoutes, {
  deps: {
    sampler: metricsSampler,
    loadHistory: (since) => metricsRepository.loadSince(since),
    historyRefreshMs: config.METRICS_FLUSH_INTERVAL_MS,
    version: config.APP_VERSION,
    startedAt: serverStartedAt,
    getDependencyStates: collectDependencyStates,
    rateLimitPerMinute: config.RATE_LIMIT_STATUS,
    metricsAuthToken: config.METRICS_AUTH_TOKEN,
  },
});
await app.register(accessRoutes, { prefix: "/api", config, accessService });
registerPrivateAccessProtection(app, config, accessService);
await app.register(roomRoutes, { prefix: "/api", config, roomStore });
await app.register(problemRoutes, { prefix: "/api" });
if (config.NODE_ENV !== "production") {
  await app.register(devLogRoutes);
}
if (config.NODE_ENV === "test") {
  logger.warn({
    event: "test_routes_enabled",
    environment: config.NODE_ENV,
  });
  await app.register(testRoutes, { roomStore });
}
await registerStaticAssets(app, {
  staticAssetDir: config.STATIC_ASSET_DIR ?? resolveDefaultStaticAssetDir(),
});

const address = await app.listen({ port: config.PORT, host: "0.0.0.0" });
logger.info({
  event: "server_listening",
  address,
  port: config.PORT,
  instance_id: instanceId,
});

const httpServer = app.server;
resources = await setupUpgradeRouting(httpServer, config, logger, accessService, {
  roomStore,
  deadlines: deadlineScheduler,
  roomTimers: rooms.timers,
  disconnectWork,
  instance: rooms.instance,
  onRoomDestroy: rooms.closures.onRoomDestroy,
  onHeartbeatLapse: rooms.heartbeat?.onLapse.bind(rooms.heartbeat),
  interviewerBackend,
  ipRateLimiter,
  operationLimiters,
  redis: redisClients ? { clients: redisClients, keyPrefix } : undefined,
});

shutdownState = createGracefulShutdown({
  httpServer,
  io: resources.io,
  wss: resources.wss,
  logger,
  destroyAllDocs: () => resources?.yjsDocs.close() ?? Promise.resolve(),
  // Rooms in Redis outlive this instance; only its users are released.
  resetRooms: () => rooms.shutDown(),
  closePool: () => pool.end(),
  stopBackgroundTasks: () => {
    stopRoomUpkeep();
    metricsSampler.stop();
    disposeProcessGauges();
    rooms.timers.clearAll();
  },
  releaseUsers: async () => {
    await rooms.releaseUsers(
      announceReleasedUsers({ getIo: () => resources?.io, deadlines: rooms.deadlines, logger }),
    );
  },
  stopDeadlines: () => deadlineScheduler.stop(),
  stopInterviewers: () => resources?.interviewers?.close() ?? Promise.resolve(),
  drainDisconnects: () => disconnectWork.drain(),
  closeReliabilityStore: () => reliabilityStore.close(),
  closeRedis: async () => {
    await rooms.closures.close();
    await roomBus.close();
    await redisClients?.close();
  },
});
const { shutdown } = shutdownState;

const onSignal = (signal: string) => {
  logger.info({ event: "shutdown_signal_received", signal });
  shutdown().then(() => process.exit(0));
};
process.on("SIGTERM", () => onSignal("SIGTERM"));
process.on("SIGINT", () => onSignal("SIGINT"));

registerProcessErrorHandlers(logger, shutdown);

import { pool } from "@codeshare/db";
import type { DependencyHealth, HealthResponse, ReliabilityStoreHealth } from "@codeshare/shared";
import type { FastifyInstance } from "fastify";
import type { CircuitState } from "../lib/circuitBreaker.js";
import type { OperationLimiterSnapshot } from "../lib/operationLimiter.js";
import type { DailyUsageSnapshot } from "../lib/reliabilityStore.js";

export interface RoomCapacity {
  activeRooms: number;
  maxActiveRooms: number;
}

export interface HealthRouteDeps {
  // Rejects when the room store can't count; health then reports degraded.
  getRoomCapacity?: () => Promise<RoomCapacity>;
  getJudge0State?: () => CircuitState | undefined;
  getGroqState?: () => CircuitState | undefined;
  getReliabilityStoreHealth?: () => Promise<ReliabilityStoreHealth | undefined>;
  getDailyUsage?: () => Promise<DailyUsageSnapshot | undefined>;
  getYjsDocCount?: () => number | undefined;
  getSocketCount?: () => number | undefined;
  getOperationLimiterSnapshots?: () => OperationLimiterSnapshot[];
  isShuttingDown?: () => boolean;
  // With a shared room store, false until this instance's heartbeat lands.
  isInstanceBeating?: () => boolean;
}

function toDependencyHealth(circuitState: CircuitState | undefined): DependencyHealth | undefined {
  if (circuitState === undefined) return undefined;
  return {
    available: circuitState !== "open",
    circuitState,
  };
}

// How long a counted value stands in for a failed or slow count.
const CAPACITY_REUSE_MS = 30_000;

/** Undefined without a source, null when it failed with no recent value to reuse. */
function roomCapacityReader(
  deps: HealthRouteDeps | undefined,
): () => Promise<RoomCapacity | null | undefined> {
  let last: { capacity: RoomCapacity; atMs: number } | undefined;
  return async () => {
    if (!deps?.getRoomCapacity) return undefined;
    try {
      const capacity = await deps.getRoomCapacity();
      last = { capacity, atMs: Date.now() };
      return capacity;
    } catch {
      // One slow count doesn't flip readiness.
      return last && Date.now() - last.atMs <= CAPACITY_REUSE_MS ? last.capacity : null;
    }
  };
}

function capacityFields(capacity: RoomCapacity | null | undefined) {
  if (!capacity) return {};
  const used = capacity.maxActiveRooms > 0 ? capacity.activeRooms / capacity.maxActiveRooms : 1;
  return {
    maxActiveRooms: capacity.maxActiveRooms,
    roomCapacityUsed: Math.round(used * 1000) / 1000,
  };
}

export async function healthRoutes(
  app: FastifyInstance,
  options?: { deps?: HealthRouteDeps },
): Promise<void> {
  const deps = options?.deps;
  let previousState: HealthResponse["status"] | null = null;
  const readRoomCapacity = roomCapacityReader(deps);

  async function buildHealthResponse({
    countRunner,
  }: {
    countRunner: boolean;
  }): Promise<HealthResponse> {
    let dbConnected = true;
    try {
      await pool.query("SELECT 1");
    } catch {
      dbConnected = false;
    }

    const judge0State = deps?.getJudge0State?.();
    const groqState = deps?.getGroqState?.();
    const reliabilityStore = await deps?.getReliabilityStoreHealth?.();
    // Store health already reports the outage, so a failed read only leaves usage out.
    const dailyUsage = await deps?.getDailyUsage?.().catch(() => undefined);
    const capacity = await readRoomCapacity();

    const judge0 = toDependencyHealth(judge0State);
    const groq = toDependencyHealth(groqState);
    const shuttingDown = deps?.isShuttingDown?.() ?? false;

    const isDegraded =
      shuttingDown ||
      !dbConnected ||
      (countRunner && judge0State === "open") ||
      reliabilityStore?.available === false ||
      capacity === null;

    const response: HealthResponse = {
      status: isDegraded ? "degraded" : "ok",
      roomCount: capacity?.activeRooms ?? 0,
      dbConnected,
      shuttingDown,
      ...capacityFields(capacity),
    };

    if (judge0 !== undefined) response.judge0 = judge0;
    if (groq !== undefined) response.groq = groq;
    if (reliabilityStore !== undefined) response.reliabilityStore = reliabilityStore;
    if (dailyUsage !== undefined) response.dailyUsage = dailyUsage;
    response.yjsDocCount = deps?.getYjsDocCount?.();
    response.socketCount = deps?.getSocketCount?.();
    response.operationLimiters = deps?.getOperationLimiterSnapshots?.();

    return response;
  }

  function appendMemoryMetrics(request: { query: unknown }, response: HealthResponse): void {
    const query = request.query as Record<string, string>;
    if (query.metrics !== "memory") {
      return;
    }
    const mem = process.memoryUsage();
    response.heapUsedMB = Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100;
    response.heapTotalMB = Math.round((mem.heapTotal / 1024 / 1024) * 100) / 100;
    response.rssMB = Math.round((mem.rss / 1024 / 1024) * 100) / 100;
  }

  app.get("/api/live", async (_request, reply) => {
    if (deps?.isShuttingDown?.()) {
      return reply.status(503).send({ status: "shutting_down" });
    }
    return reply.send({ status: "alive" });
  });

  app.get("/api/ready", async (request, reply) => {
    const response = await buildHealthResponse({ countRunner: false });
    appendMemoryMetrics(request, response);
    // Users seated before the first beat can't be repaired by peers, so take no traffic yet.
    const isBeating = deps?.isInstanceBeating?.() ?? true;
    return reply.status(response.status === "ok" && isBeating ? 200 : 503).send(response);
  });

  app.get("/api/health", async (request): Promise<HealthResponse> => {
    const response = await buildHealthResponse({ countRunner: true });

    if (previousState !== null && previousState !== response.status) {
      request.log.warn(
        {
          event: "service_health_state_changed",
          dependency: "postgres",
          previous_state: previousState,
          next_state: response.status,
          db_connected: response.dbConnected,
          reliability_store_available: response.reliabilityStore?.available,
          shutting_down: response.shuttingDown,
        },
        "Service health state changed",
      );
    }
    previousState = response.status;

    appendMemoryMetrics(request, response);

    return response;
  });
}

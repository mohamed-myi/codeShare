import type { Logger } from "pino";
import type { Config } from "../config.js";
import { MemoryRoomStore } from "./MemoryRoomStore.js";
import { RedisRoomStore, UPDATE_BUDGET_MS } from "./RedisRoomStore.js";
import { type RoomOptions, STALE_LOCK_MARGIN_MS } from "./Room.js";
import { type HeartbeatClient, InstanceHeartbeat } from "./redisRoomStore/instanceHeartbeat.js";

export type RoomStoreConfig = Pick<
  Config,
  | "STATE_STORE"
  | "REDIS_KEY_PREFIX"
  | "MAX_ACTIVE_ROOMS"
  | "ROOM_IDLE_TTL_MS"
  | "ROOM_SWEEP_INTERVAL_MS"
  | "ROOM_GRACE_PERIOD_MS"
  | "ROOM_MAX_SUBMISSIONS"
  | "ROOM_MAX_IMPORTS"
  | "ROOM_MAX_CUSTOM_TEST_CASES"
  | "JUDGE0_REQUEST_TIMEOUT_MS"
  | "GROQ_REQUEST_TIMEOUT_MS"
>;

/** The part of RedisClients the room store uses. */
export interface RoomStoreRedis {
  command: HeartbeatClient;
  commandTimeoutMs: number;
}

export interface RoomStoreDeps {
  logger: Logger;
  /** Required for STATE_STORE=redis. */
  redis?: RoomStoreRedis;
  /** Time one store write may take. Tests shorten it along with the heartbeat TTL. */
  updateBudgetMs?: number;
}

/** Room limits from config, for both stores. */
export function roomOptionsFromConfig(config: RoomStoreConfig): RoomOptions {
  return {
    submissionLimit: config.ROOM_MAX_SUBMISSIONS,
    importLimit: config.ROOM_MAX_IMPORTS,
    customTestCaseLimit: config.ROOM_MAX_CUSTOM_TEST_CASES,
    gracePeriodMs: config.ROOM_GRACE_PERIOD_MS,
    executionStaleMs: config.JUDGE0_REQUEST_TIMEOUT_MS + STALE_LOCK_MARGIN_MS,
    hintStreamStaleMs: config.GROQ_REQUEST_TIMEOUT_MS + STALE_LOCK_MARGIN_MS,
  };
}

/** Room key TTL: twice the idle limit plus a sweep, so it only removes rooms no sweep reached. */
export function roomKeyTtlMs(config: RoomStoreConfig): number {
  return 2 * config.ROOM_IDLE_TTL_MS + config.ROOM_SWEEP_INTERVAL_MS;
}

/** The store for STATE_STORE. Both stores hand out copies and refuse the same invalid rooms. */
export function createRoomStore(
  config: RoomStoreConfig,
  deps: RoomStoreDeps,
): MemoryRoomStore | RedisRoomStore {
  if (config.STATE_STORE === "memory") {
    return new MemoryRoomStore({
      maxRooms: config.MAX_ACTIVE_ROOMS,
      roomOptions: roomOptionsFromConfig(config),
    });
  }
  const redis = requireRedis(deps);
  return new RedisRoomStore({
    client: redis.command,
    commandTimeoutMs: redis.commandTimeoutMs,
    keyPrefix: config.REDIS_KEY_PREFIX,
    logger: deps.logger,
    maxRooms: config.MAX_ACTIVE_ROOMS,
    roomTtlMs: roomKeyTtlMs(config),
    roomOptions: roomOptionsFromConfig(config),
    updateBudgetMs: deps.updateBudgetMs,
  });
}

/** The heartbeat for this process; undefined for STATE_STORE=memory, which has 1 instance. */
export function createInstanceHeartbeat(
  config: RoomStoreConfig,
  deps: RoomStoreDeps & { instanceId: string; heartbeatTtlMs?: number },
): InstanceHeartbeat | undefined {
  if (config.STATE_STORE === "memory") return undefined;
  const redis = requireRedis(deps);
  return new InstanceHeartbeat({
    client: redis.command,
    commandTimeoutMs: redis.commandTimeoutMs,
    keyPrefix: config.REDIS_KEY_PREFIX,
    instanceId: deps.instanceId,
    logger: deps.logger,
    ttlMs: deps.heartbeatTtlMs,
    // A join's binding must outlive its store write.
    bindWriteMs: deps.updateBudgetMs ?? UPDATE_BUDGET_MS,
  });
}

function requireRedis(deps: RoomStoreDeps): RoomStoreRedis {
  if (!deps.redis) throw new Error("STATE_STORE=redis needs connected Redis clients");
  return deps.redis;
}

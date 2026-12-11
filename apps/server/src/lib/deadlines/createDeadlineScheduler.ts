import type { Logger } from "pino";
import type { Config } from "../../config.js";
import type { RedisCommandClient } from "../reliabilityStore.js";
import type { DeadlineScheduler } from "./deadline.js";
import { MemoryDeadlineScheduler } from "./memoryDeadlineScheduler.js";
import { RedisDeadlineScheduler } from "./redisDeadlineScheduler.js";

/** Where the rooms are kept. */
export type RoomStoreKind = Config["STATE_STORE"];

export interface DeadlineSchedulerConfig {
  // Not STATE_STORE: with rooms in this process, another instance would claim a deadline,
  // find no room and drop it. So deadlines go to Redis only when rooms do.
  roomStoreKind: RoomStoreKind;
  REDIS_KEY_PREFIX: Config["REDIS_KEY_PREFIX"];
}

export interface DeadlineSchedulerDeps {
  logger: Logger;
  /** Required for a Redis room store. */
  redisClients?: { command: RedisCommandClient; commandTimeoutMs: number };
}

export function createDeadlineScheduler(
  config: DeadlineSchedulerConfig,
  deps: DeadlineSchedulerDeps,
): DeadlineScheduler {
  if (config.roomStoreKind === "memory") {
    return new MemoryDeadlineScheduler({ logger: deps.logger });
  }
  if (!deps.redisClients) {
    throw new Error("A Redis room store needs connected Redis clients for deadlines");
  }
  return new RedisDeadlineScheduler({
    client: deps.redisClients.command,
    commandTimeoutMs: deps.redisClients.commandTimeoutMs,
    keyPrefix: config.REDIS_KEY_PREFIX,
    logger: deps.logger,
  });
}

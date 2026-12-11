import type { Logger } from "pino";
import type { Config } from "../../config.js";
import type { RedisClients } from "../redis/clients.js";
import type { DeadlineScheduler } from "./deadline.js";
import { MemoryDeadlineScheduler } from "./memoryDeadlineScheduler.js";
import { RedisDeadlineScheduler } from "./redisDeadlineScheduler.js";

export interface DeadlineSchedulerDeps {
  logger: Logger;
  /** Required when STATE_STORE=redis. */
  redisClients?: RedisClients;
}

export function createDeadlineScheduler(
  config: Pick<Config, "STATE_STORE" | "REDIS_KEY_PREFIX">,
  deps: DeadlineSchedulerDeps,
): DeadlineScheduler {
  if (config.STATE_STORE === "memory") {
    return new MemoryDeadlineScheduler({ logger: deps.logger });
  }
  if (!deps.redisClients) {
    throw new Error("STATE_STORE=redis needs connected Redis clients for deadlines");
  }
  return new RedisDeadlineScheduler({
    client: deps.redisClients.command,
    commandTimeoutMs: deps.redisClients.commandTimeoutMs,
    keyPrefix: config.REDIS_KEY_PREFIX,
    logger: deps.logger,
  });
}

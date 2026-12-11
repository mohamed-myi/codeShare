import { describe, expect, it } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRedisClient, type RedisClients } from "../../redis/clients.js";
import { createDeadlineScheduler } from "../createDeadlineScheduler.js";
import { MemoryDeadlineScheduler } from "../memoryDeadlineScheduler.js";
import { RedisDeadlineScheduler } from "../redisDeadlineScheduler.js";

const logger = createCapturingLogger().logger;

/** Clients that never connect; the factory only stores them. */
function unconnectedClients(): RedisClients {
  const options = { url: "redis://127.0.0.1:1", connectTimeoutMs: 10, logger };
  return {
    command: createRedisClient("command", options),
    subscriber: createRedisClient("subscriber", options),
    commandTimeoutMs: 1_000,
    close: async () => undefined,
  };
}

describe("createDeadlineScheduler", () => {
  it("uses the memory scheduler for STATE_STORE=memory", () => {
    const scheduler = createDeadlineScheduler(
      { STATE_STORE: "memory", REDIS_KEY_PREFIX: "codeshare:" },
      { logger },
    );

    expect(scheduler).toBeInstanceOf(MemoryDeadlineScheduler);
  });

  it("uses the Redis scheduler for STATE_STORE=redis", () => {
    const scheduler = createDeadlineScheduler(
      { STATE_STORE: "redis", REDIS_KEY_PREFIX: "codeshare:" },
      { logger, redisClients: unconnectedClients() },
    );

    expect(scheduler).toBeInstanceOf(RedisDeadlineScheduler);
  });

  it("throws for STATE_STORE=redis without Redis clients", () => {
    expect(() =>
      createDeadlineScheduler({ STATE_STORE: "redis", REDIS_KEY_PREFIX: "codeshare:" }, { logger }),
    ).toThrow(/Redis clients/);
  });
});

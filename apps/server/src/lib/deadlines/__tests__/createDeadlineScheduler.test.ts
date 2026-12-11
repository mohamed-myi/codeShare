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
  it("uses the memory scheduler for a memory room store", () => {
    const scheduler = createDeadlineScheduler(
      { roomStoreKind: "memory", REDIS_KEY_PREFIX: "codeshare:" },
      { logger },
    );

    expect(scheduler).toBeInstanceOf(MemoryDeadlineScheduler);
  });

  it("never gives a memory room store a Redis scheduler, even with Redis clients", () => {
    const scheduler = createDeadlineScheduler(
      { roomStoreKind: "memory", REDIS_KEY_PREFIX: "codeshare:" },
      { logger, redisClients: unconnectedClients() },
    );

    expect(scheduler).toBeInstanceOf(MemoryDeadlineScheduler);
  });

  it("uses the Redis scheduler for a Redis room store", () => {
    const scheduler = createDeadlineScheduler(
      { roomStoreKind: "redis", REDIS_KEY_PREFIX: "codeshare:" },
      { logger, redisClients: unconnectedClients() },
    );

    expect(scheduler).toBeInstanceOf(RedisDeadlineScheduler);
  });

  it("rejects a handler timeout that isn't shorter than the visibility timeout", () => {
    const clients = unconnectedClients();
    const build = (handlerTimeoutMs: number) =>
      new RedisDeadlineScheduler({
        client: clients.command,
        commandTimeoutMs: 1_000,
        keyPrefix: "codeshare:",
        logger,
        visibilityTimeoutMs: 1_000,
        handlerTimeoutMs,
      });

    expect(() => build(1_000)).toThrow(RangeError);
    expect(build(999)).toBeInstanceOf(RedisDeadlineScheduler);
  });

  it("throws for a Redis room store without Redis clients", () => {
    expect(() =>
      createDeadlineScheduler(
        { roomStoreKind: "redis", REDIS_KEY_PREFIX: "codeshare:" },
        { logger },
      ),
    ).toThrow(/Redis clients/);
  });
});

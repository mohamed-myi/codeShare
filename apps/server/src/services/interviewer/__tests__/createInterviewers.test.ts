import { describe, expect, it } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRedisClient } from "../../../lib/redis/clients.js";
import { createRoomBus } from "../../../lib/roomBus.js";
import { createInterviewerBackend } from "../createInterviewers.js";
import { MemoryInterviewerStore } from "../interviewerStore.js";

const logger = createCapturingLogger().logger;

/** Redis deps that never connect; the factory only stores them. */
function unconnectedRedis() {
  const command = createRedisClient("command", {
    url: "redis://127.0.0.1:1",
    connectTimeoutMs: 10,
    logger,
  });
  return {
    client: command,
    commandTimeoutMs: 1_000,
    keyPrefix: "codeshare:",
    stateTtlMs: 60_000,
    bus: createRoomBus({ kind: "memory", keyPrefix: "codeshare:", logger }),
  };
}

describe("createInterviewerBackend", () => {
  it("keeps the interviewer in this process for a memory room store", () => {
    const backend = createInterviewerBackend({ roomStoreKind: "memory" }, { logger });

    expect(backend.store).toBeInstanceOf(MemoryInterviewerStore);
  });

  it("never gives a memory room store Redis interviewer state, even with Redis clients", () => {
    const redis = unconnectedRedis();

    const backend = createInterviewerBackend({ roomStoreKind: "memory" }, { logger, redis });

    expect(backend.store).toBeInstanceOf(MemoryInterviewerStore);
    expect(backend.bus).not.toBe(redis.bus);
  });

  it("uses Redis state and the shared bus for a Redis room store", () => {
    const redis = unconnectedRedis();

    const backend = createInterviewerBackend({ roomStoreKind: "redis" }, { logger, redis });

    expect(backend.store).not.toBeInstanceOf(MemoryInterviewerStore);
    expect(backend.bus).toBe(redis.bus);
  });

  it("refuses a Redis room store without Redis", () => {
    expect(() => createInterviewerBackend({ roomStoreKind: "redis" }, { logger })).toThrow(/Redis/);
  });
});

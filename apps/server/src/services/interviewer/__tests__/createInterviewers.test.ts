import { describe, expect, it } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRedisClient } from "../../../lib/redis/clients.js";
import { createRoomBus } from "../../../lib/roomBus.js";
import { createInterviewerBackend, INTERVIEWER_LEASE_TTL_MS } from "../createInterviewers.js";
import { MemoryInterviewerStore } from "../interviewerStore.js";

const logger = createCapturingLogger().logger;

const bus = createRoomBus({ kind: "memory", keyPrefix: "codeshare:", logger });

/** Redis deps that never connect; the factory only stores them. */
function unconnectedRedis() {
  const command = createRedisClient("command", {
    url: "redis://127.0.0.1:1",
    connectTimeoutMs: 10,
    logger,
  });
  return { client: command, commandTimeoutMs: 1_000, keyPrefix: "codeshare:", stateTtlMs: 60_000 };
}

describe("createInterviewerBackend", () => {
  it("keeps the interviewer in this process for a memory room store", () => {
    const backend = createInterviewerBackend({ roomStoreKind: "memory" }, { logger, bus });

    expect(backend.store).toBeInstanceOf(MemoryInterviewerStore);
    expect(backend.bus).toBe(bus);
  });

  it("never gives a memory room store Redis interviewer state, even with Redis clients", () => {
    const redis = unconnectedRedis();

    const backend = createInterviewerBackend({ roomStoreKind: "memory" }, { logger, bus, redis });

    expect(backend.store).toBeInstanceOf(MemoryInterviewerStore);
  });

  it("uses Redis state and the room bus for a Redis room store", () => {
    const redis = unconnectedRedis();

    const backend = createInterviewerBackend({ roomStoreKind: "redis" }, { logger, bus, redis });

    expect(backend.store).not.toBeInstanceOf(MemoryInterviewerStore);
    expect(backend.bus).toBe(bus);
  });

  it("refuses a Redis room store without Redis", () => {
    expect(() => createInterviewerBackend({ roomStoreKind: "redis" }, { logger, bus })).toThrow(
      /Redis/,
    );
  });

  it("keeps the lease TTL it was given, so runners renew and sweep inside it", () => {
    const standard = createInterviewerBackend({ roomStoreKind: "memory" }, { logger, bus });
    const short = createInterviewerBackend(
      { roomStoreKind: "memory" },
      { logger, bus, leaseTtlMs: 600 },
    );

    expect(standard.leaseTtlMs).toBe(INTERVIEWER_LEASE_TTL_MS);
    expect(short.leaseTtlMs).toBe(600);
  });
});

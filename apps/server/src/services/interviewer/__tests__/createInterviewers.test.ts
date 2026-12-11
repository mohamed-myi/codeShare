import type { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRedisClient } from "../../../lib/redis/clients.js";
import { createRoomBus } from "../../../lib/roomBus.js";
import { MemoryRoomStore } from "../../../models/MemoryRoomStore.js";
import type { LapseListener } from "../../../models/redisRoomStore/instanceHeartbeat.js";
import {
  createInterviewerBackend,
  createInterviewers,
  INTERVIEWER_LEASE_TTL_MS,
} from "../createInterviewers.js";
import { MemoryInterviewerStore } from "../interviewerStore.js";
import { fakeAgentConfig } from "./supervisorHarness.js";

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

/** A listener source like RoomClosures', which the test fires by hand. */
function manualSource() {
  const listeners: Array<(roomCode: string) => void> = [];
  return {
    source: (listener: (roomCode: string) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    fire: (roomCode: string) => {
      for (const listener of listeners) listener(roomCode);
    },
  };
}

describe("createInterviewers", () => {
  it("stops the runner on every room destroy and deletes the keys only where it was removed", async () => {
    const destroyed = manualSource();
    const removedHere = manualSource();
    const io = { of: () => ({ adapter: { rooms: new Map() } }) } as unknown as Server;
    const supervisor = createInterviewers({
      io,
      logger,
      roomStore: new MemoryRoomStore(),
      agent: fakeAgentConfig(),
      rooms: { onRoomDestroy: destroyed.source, onRoomRemovedHere: removedHere.source },
    });
    if (!supervisor) throw new Error("expected a supervisor");
    const forgetRoom = vi.spyOn(supervisor, "forgetRoom");
    const destroyInterviewer = vi.spyOn(supervisor, "destroyInterviewer");

    destroyed.fire("abc-def");
    removedHere.fire("ghj-kmn");
    await supervisor.close();

    expect(forgetRoom).toHaveBeenCalledExactlyOnceWith("abc-def");
    expect(destroyInterviewer).toHaveBeenCalledExactlyOnceWith("ghj-kmn");
  });

  it("re-checks the runners' leases when this instance's heartbeat lapses", async () => {
    let onLapse: LapseListener = () => undefined;
    const io = { of: () => ({ adapter: { rooms: new Map() } }) } as unknown as Server;
    const supervisor = createInterviewers({
      io,
      logger,
      roomStore: new MemoryRoomStore(),
      agent: fakeAgentConfig(),
      rooms: {
        onHeartbeatLapse: (listener) => {
          onLapse = listener;
          return () => undefined;
        },
      },
    });
    if (!supervisor) throw new Error("expected a supervisor");
    const recheckLeases = vi.spyOn(supervisor, "recheckLeases");

    onLapse(20_000);
    await supervisor.close();

    expect(recheckLeases).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createCapturingLogger } from "../../__tests__/helpers/logCaptureHelper.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { MemoryInterviewerStore } from "../../services/interviewer/interviewerStore.js";
import { MemoryDeadlineScheduler } from "../deadlines/memoryDeadlineScheduler.js";
import { RedisDeadlineScheduler } from "../deadlines/redisDeadlineScheduler.js";
import { appMetrics } from "../metrics/appMetrics.js";
import { metricsRegistry } from "../metrics/registry.js";
import { createRoomBus, type RoomBus } from "../roomBus.js";
import { createRoomRuntime, type RoomRuntime, releaseInstanceRooms } from "../roomRuntime.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

describe("createRoomRuntime", () => {
  let bus: RoomBus;
  let runtime: RoomRuntime;

  beforeEach(async () => {
    vi.useFakeTimers();
    metricsRegistry.reset();
    const { logger } = createCapturingLogger();
    bus = createRoomBus({ kind: "memory", keyPrefix: "test:", logger });
    runtime = createRoomRuntime({
      config: createTestConfig({ STATE_STORE: "memory", MAX_ACTIVE_ROOMS: 2 }),
      logger,
      bus,
      instanceId: INSTANCE_ID,
    });
    await runtime.closures.listen();
  });

  afterEach(async () => {
    await runtime.closures.close();
    await bus.close();
    vi.useRealTimers();
  });

  it("runs as a single bound instance with no heartbeat in memory mode", async () => {
    expect(runtime.heartbeat).toBeUndefined();
    expect(runtime.instance.id).toBe(INSTANCE_ID);
    expect(runtime.instance.isBeating()).toBe(true);
    await expect(runtime.instance.liveness("another-instance")).resolves.toBe("unknown");
  });

  it("keeps deadlines where the rooms are", () => {
    const redis = {
      command: { sendCommand: vi.fn(), on: vi.fn(), off: vi.fn() },
      commandTimeoutMs: 100,
    };
    const shared = createRoomRuntime({
      config: createTestConfig({ STATE_STORE: "redis" }),
      logger: createCapturingLogger().logger,
      bus,
      instanceId: INSTANCE_ID,
      redis,
    });

    expect(runtime.deadlines).toBeInstanceOf(MemoryDeadlineScheduler);
    expect(shared.deadlines).toBeInstanceOf(RedisDeadlineScheduler);
  });

  it("keeps the interviewer's state, lease and events where the rooms are", () => {
    const redis = {
      command: { sendCommand: vi.fn(), on: vi.fn(), off: vi.fn() },
      commandTimeoutMs: 100,
    };
    const shared = createRoomRuntime({
      config: createTestConfig({ STATE_STORE: "redis" }),
      logger: createCapturingLogger().logger,
      bus,
      instanceId: INSTANCE_ID,
      redis,
      interviewerLeaseTtlMs: 600,
    });

    expect(runtime.interviewerBackend.store).toBeInstanceOf(MemoryInterviewerStore);
    expect(runtime.interviewerBackend.bus).toBe(bus);
    expect(shared.interviewerBackend.store).not.toBeInstanceOf(MemoryInterviewerStore);
    expect(shared.interviewerBackend.bus).toBe(bus);
    expect(shared.interviewerBackend.leaseTtlMs).toBe(600);
  });

  it("uses the configured room cap", async () => {
    await runtime.store.create("collaboration");
    await runtime.store.create("collaboration");

    await expect(runtime.store.create("collaboration")).rejects.toThrow();
  });

  it("counts each create and each removal once, whichever path removed the room", async () => {
    const first = await runtime.store.create("collaboration");
    const second = await runtime.store.create("interview");

    await runtime.store.destroy(first.roomCode);
    await runtime.store.destroy(first.roomCode);
    await runtime.store.destroyIf(second.roomCode, () => true);

    expect(appMetrics.roomsCreated.total()).toBe(2);
    expect(appMetrics.roomsDestroyed.total()).toBe(2);
  });

  it("runs local cleanup for a removed room: listeners and room timers", async () => {
    const { roomCode } = await runtime.store.create("collaboration");
    const listener = vi.fn();
    const roomTimer = vi.fn();
    runtime.closures.onRoomDestroy(listener);
    runtime.timers.set(roomCode, "user-1", 1_000, roomTimer);

    await runtime.store.destroy(roomCode);
    vi.advanceTimersByTime(1_000);

    expect(listener).toHaveBeenCalledExactlyOnceWith(roomCode);
    expect(roomTimer).not.toHaveBeenCalled();
  });

  it("tells removal listeners once per room, for a direct destroy and an idle sweep's", async () => {
    const direct = await runtime.store.create("collaboration");
    const idle = await runtime.store.create("interview");
    const removed = vi.fn();
    runtime.closures.onRoomRemovedHere(removed);

    await runtime.store.destroy(direct.roomCode);
    await runtime.store.destroy(direct.roomCode);
    await runtime.store.destroyIf(idle.roomCode, () => true);

    expect(removed.mock.calls).toEqual([[direct.roomCode], [idle.roomCode]]);
  });

  it("destroys every room on shutdown in memory mode", async () => {
    await runtime.store.create("collaboration");
    await runtime.store.create("interview");
    const onUsersReleased = vi.fn(async () => {});

    // No other instance can take a seat back, so nothing is released first.
    expect(await runtime.releaseUsers(onUsersReleased)).toBe(0);
    await runtime.shutDown();

    expect(onUsersReleased).not.toHaveBeenCalled();
    expect(await runtime.store.count()).toBe(0);
  });
});

describe("releaseInstanceRooms", () => {
  const OTHER_ID = "22222222-2222-4222-8222-222222222222";

  it("marks only this instance's users disconnected and keeps every room", async () => {
    vi.setSystemTime(new Date("2099-01-01T00:00:00Z"));
    const store = new MemoryRoomStore();
    const { roomCode } = await store.create("collaboration");
    const { roomCode: otherCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      room.bindUserInstance(room.addUser("Alice", "peer", "socket-1").id, INSTANCE_ID);
      room.bindUserInstance(room.addUser("Bob", "peer", "socket-2").id, OTHER_ID);
    });
    await store.update(otherCode, (room) => {
      room.bindUserInstance(room.addUser("Cam", "peer", "socket-3").id, OTHER_ID);
    });
    const update = vi.spyOn(store, "update");
    const onUsersReleased = vi.fn(async () => {});

    const released = await releaseInstanceRooms({
      store,
      instanceId: INSTANCE_ID,
      logger: createCapturingLogger().logger,
      onUsersReleased,
    });

    const room = await store.get(roomCode);
    expect(released).toBe(1);
    expect(onUsersReleased).toHaveBeenCalledExactlyOnceWith(
      roomCode,
      [
        {
          userId: room?.users[0]?.id,
          graceEndsAtMs: Date.now() + (room?.gracePeriodMs ?? 0),
          socketId: "socket-1",
        },
      ],
      room?.version,
    );
    expect(room?.users.map((user) => user.connected)).toEqual([false, true]);
    expect(room?.users[0]?.disconnectedAt).toBe(Date.now());
    expect((await store.get(otherCode))?.users[0]?.connected).toBe(true);
    // A room with none of this instance's users isn't written.
    expect(update).toHaveBeenCalledTimes(1);
  });
});

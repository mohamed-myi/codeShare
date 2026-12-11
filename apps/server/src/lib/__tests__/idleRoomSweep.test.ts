import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapStoreForPurity } from "../../__tests__/helpers/frozenStoreHelper.js";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { observeRoomStore } from "../../models/observedRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";
import { type IdleRoomSweepOptions, startIdleRoomSweep, sweepIdleRooms } from "../idleRoomSweep.js";

const IDLE_TTL_MS = 5 * 60 * 1000;
const NOW = new Date("2099-01-01T00:00:00Z");

describe("idle room sweep", () => {
  let store: ManagedRoomStore;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    store = wrapStoreForPurity(new MemoryRoomStore());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function createRoom(lastActivity: string, connectedUsers = 0): Promise<string> {
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      for (let index = 0; index < connectedUsers; index += 1) {
        room.addUser(`User ${index}`, "peer", `socket-${index}`);
      }
      room.lastActivityAt = new Date(lastActivity);
    });
    return roomCode;
  }

  function sweep(target: IdleRoomSweepOptions["store"] = store) {
    return sweepIdleRooms(
      {
        store: target,
        idleRoomTtlMs: IDLE_TTL_MS,
        logger: captureLogs().logger,
      },
      Date.now(),
    );
  }

  it("destroys rooms with no connected users after the idle ttl", async () => {
    const observer = { onCreated: vi.fn(), onDestroyed: vi.fn() };
    const observed = observeRoomStore(store, observer);
    const roomCode = await createRoom("2098-12-31T23:50:00Z");

    const destroyed = await sweep(observed);

    expect(destroyed).toBe(1);
    expect(await store.get(roomCode)).toBeUndefined();
    expect(observer.onDestroyed).toHaveBeenCalledExactlyOnceWith(roomCode);
  });

  it("keeps active rooms and recently active empty rooms", async () => {
    const activeRoom = await createRoom("2098-12-31T23:00:00Z", 1);
    const recentRoom = await createRoom("2098-12-31T23:59:00Z");

    const destroyed = await sweep();

    expect(destroyed).toBe(0);
    expect(await store.get(activeRoom)).toBeDefined();
    expect(await store.get(recentRoom)).toBeDefined();
  });

  it("keeps a room that a user joins after the sweep started", async () => {
    const roomCode = await createRoom("2098-12-31T23:50:00Z");
    const joinFirst: IdleRoomSweepOptions["store"] = {
      listCodes: (options) => store.listCodes(options),
      destroyIf: async (code, shouldDestroy) => {
        await store.update(code, (room) => {
          room.addUser("Alice", "peer", "socket-1");
        });
        return store.destroyIf(code, shouldDestroy);
      },
    };

    const destroyed = await sweep(joinFirst);

    expect(destroyed).toBe(0);
    expect((await store.get(roomCode))?.users).toHaveLength(1);
  });

  it("logs a room it can't check and goes on to the next room", async () => {
    const failingCode = await createRoom("2098-12-31T23:50:00Z");
    const idleCode = await createRoom("2098-12-31T23:50:00Z");
    const logs = captureLogs();
    const partlyFailing: IdleRoomSweepOptions["store"] = {
      listCodes: (options) => store.listCodes(options),
      destroyIf: (code, shouldDestroy) =>
        code === failingCode
          ? Promise.reject(new Error("store unavailable"))
          : store.destroyIf(code, shouldDestroy),
    };

    const destroyed = await sweepIdleRooms({
      store: partlyFailing,
      idleRoomTtlMs: IDLE_TTL_MS,
      logger: logs.logger,
    });

    expect(destroyed).toBe(1);
    expect(await store.get(failingCode)).toBeDefined();
    expect(await store.get(idleCode)).toBeUndefined();
    expect(logs.entries().map((entry) => entry.event)).toContain("idle_room_sweep_failed");
  });

  it("skips a tick while the previous sweep is still running", async () => {
    let calls = 0;
    const slowStore: IdleRoomSweepOptions["store"] = {
      listCodes: (options) => store.listCodes(options),
      destroyIf: () => {
        calls += 1;
        return new Promise<boolean>(() => {});
      },
    };
    await createRoom("2098-12-31T23:50:00Z");
    const stop = startIdleRoomSweep({
      store: slowStore,
      idleRoomTtlMs: IDLE_TTL_MS,
      intervalMs: 1_000,
      logger: captureLogs().logger,
    });

    await vi.advanceTimersByTimeAsync(3_500);
    stop();

    expect(calls).toBe(1);
  });
});

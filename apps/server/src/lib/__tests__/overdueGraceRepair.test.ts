import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapStoreForPurity } from "../../__tests__/helpers/frozenStoreHelper.js";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";
import { MemoryDeadlineScheduler } from "../deadlines/memoryDeadlineScheduler.js";
import { sweepIdleRooms } from "../idleRoomSweep.js";
import { overdueGraceRepair } from "../overdueGraceRepair.js";

const NOW = new Date("2099-01-01T00:00:00Z");
const GRACE_MS = 60_000;

describe("overdue grace repair in the sweep", () => {
  let store: ManagedRoomStore;
  let deadlines: MemoryDeadlineScheduler;
  const emit = vi.fn();
  const to = vi.fn(() => ({ emit }));
  const io = { to } as unknown as Server;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    emit.mockClear();
    to.mockClear();
    store = wrapStoreForPurity(new MemoryRoomStore({ roomOptions: { gracePeriodMs: GRACE_MS } }));
    deadlines = new MemoryDeadlineScheduler({ logger: captureLogs().logger });
  });

  afterEach(async () => {
    await deadlines.stop();
    vi.useRealTimers();
  });

  /** Alice left `leftAgoMs` ago and has no grace deadline; Bob is still connected. */
  async function roomWithAliceGone(leftAgoMs: number): Promise<string> {
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      const alice = room.addUser("Alice", "peer", "socket-alice");
      room.addUser("Bob", "peer", "socket-bob");
      alice.connected = false;
      alice.socketId = null;
      alice.disconnectedAt = NOW.getTime() - leftAgoMs;
    });
    return roomCode;
  }

  function repairWith(getIo: () => Server | undefined = () => io) {
    return overdueGraceRepair({ store, getIo, deadlines, logger: captureLogs().logger });
  }

  const names = async (roomCode: string) =>
    (await store.get(roomCode))?.users.map((user) => user.displayName);

  it("removes a user whose grace period ended with no deadline, and tells the room once", async () => {
    const roomCode = await roomWithAliceGone(GRACE_MS + 1);
    const repair = repairWith();

    // 2 instances sweeping at once; the mutator's re-check lets 1 remove.
    await Promise.all([repair(roomCode), repair(roomCode)]);

    expect(await names(roomCode)).toEqual(["Bob"]);
    // AC-F77: the removal also tells the room who left, once.
    expect(to.mock.calls).toEqual([[["socket-bob"]], [["socket-bob"]]]);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledWith(SocketEvents.USER_DEPARTED, {
      userId: expect.any(String),
      displayName: "Alice",
      stateVersion: expect.any(Number),
    });
    expect(emit).toHaveBeenCalledWith(SocketEvents.YJS_TOKEN_ROTATED, {
      yjsToken: expect.any(String),
      // The other sweep's re-check commits too, so the order decides the number.
      stateVersion: expect.any(Number),
    });
  });

  it("keeps a user still inside the grace period", async () => {
    const roomCode = await roomWithAliceGone(GRACE_MS - 1);

    await repairWith()(roomCode);

    expect(await names(roomCode)).toEqual(["Alice", "Bob"]);
    expect(emit).not.toHaveBeenCalled();
  });

  it("waits until the server listens", async () => {
    const roomCode = await roomWithAliceGone(GRACE_MS + 1);

    await repairWith(() => undefined)(roomCode);

    expect(await names(roomCode)).toEqual(["Alice", "Bob"]);
  });

  it("runs before the idle check of each swept room", async () => {
    const roomCode = await roomWithAliceGone(GRACE_MS + 1);
    const repair = repairWith();

    await sweepIdleRooms({
      store,
      idleRoomTtlMs: 10 * GRACE_MS,
      logger: captureLogs().logger,
      startRepair: () => repair,
    });

    expect(await names(roomCode)).toEqual(["Bob"]);
  });
});

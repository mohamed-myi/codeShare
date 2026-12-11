import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRoomStore } from "../MemoryRoomStore.js";
import { roomManager } from "../RoomManager.js";
import { registerRoomStoreContract } from "./roomStoreContract.js";

afterEach(() => {
  roomManager.resetRooms();
  roomManager.resetDefaults();
});

registerRoomStoreContract("MemoryRoomStore with live objects", {
  makeStore: () => new MemoryRoomStore(),
  isolatesSnapshots: false,
});

registerRoomStoreContract("MemoryRoomStore with cloneOnRead", {
  makeStore: () => new MemoryRoomStore({ cloneOnRead: true }),
  isolatesSnapshots: true,
});

describe("MemoryRoomStore with live objects", () => {
  it("get and update use the same object as roomManager.getRoom", async () => {
    const store = new MemoryRoomStore();
    const room = await store.create("collaboration");

    expect(roomManager.getRoom(room.roomCode)).toBe(room);
    expect(await store.get(room.roomCode)).toBe(room);
    await store.update(room.roomCode, (live) => {
      expect(live).toBe(room);
    });
  });

  it("sees changes made through roomManager.getRoom", async () => {
    const store = new MemoryRoomStore();
    const room = await store.create("collaboration");

    const live = roomManager.getRoom(room.roomCode);
    if (!live) throw new Error("room missing");
    live.hintsUsed = 2;

    expect((await store.get(room.roomCode))?.hintsUsed).toBe(2);
  });

  it("normalizes the room code like roomManager.getRoom", async () => {
    const store = new MemoryRoomStore();
    const room = await store.create("collaboration");

    expect(await store.get(room.roomCode.toUpperCase())).toBe(room);
  });
});

describe("MemoryRoomStore with cloneOnRead", () => {
  it("writes the updated room back so roomManager.getRoom sees it", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("collaboration");

    await store.update(roomCode, (room) => {
      room.problemId = "problem-1";
    });

    expect(roomManager.getRoom(roomCode)?.problemId).toBe("problem-1");
  });

  it("keeps grace period timers after an update", async () => {
    vi.useFakeTimers();
    try {
      const store = new MemoryRoomStore({ cloneOnRead: true });
      const { roomCode } = await store.create("collaboration");
      const userId = await store.update(roomCode, (room) => room.addUser("A", "peer", "s1").id);
      const onExpire = vi.fn();
      roomManager.getRoom(roomCode)?.startGracePeriod(userId as string, onExpire);

      await store.update(roomCode, (room) => {
        room.hintsUsed = 1;
      });
      roomManager.getRoom(roomCode)?.cancelGracePeriod(userId as string);
      vi.runAllTimers();

      expect(onExpire).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fire destroy listeners when it writes a room back", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("collaboration");
    const listener = vi.fn();
    const unsubscribe = roomManager.onDestroy(listener);

    try {
      await store.update(roomCode, (room) => {
        room.hintsUsed = 1;
      });
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});

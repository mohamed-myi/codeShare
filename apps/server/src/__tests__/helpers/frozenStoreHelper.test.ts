import { afterEach, describe, expect, it } from "vitest";
import { registerRoomStoreContract } from "../../models/__tests__/roomStoreContract.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import { deepFreeze, wrapStoreForPurity } from "./frozenStoreHelper.js";

afterEach(() => {
  roomManager.resetRooms();
});

registerRoomStoreContract("purity wrapper over live objects", {
  makeStore: () => wrapStoreForPurity(new MemoryRoomStore()),
  isolatesSnapshots: false,
});

// The isolation tests write to snapshots, which throws here by design.
registerRoomStoreContract("purity wrapper over cloneOnRead", {
  makeStore: () => wrapStoreForPurity(new MemoryRoomStore({ cloneOnRead: true })),
  isolatesSnapshots: false,
});

describe("wrapStoreForPurity", () => {
  it("returns deeply frozen snapshots from get", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      room.addUser("Alice", "peer", "socket-1");
    });

    const snapshot = await store.get(roomCode);
    if (!snapshot) throw new Error("room missing");

    expect(() => {
      snapshot.hintsUsed = 3;
    }).toThrow(TypeError);
    expect(() => {
      snapshot.users[0].connected = false;
    }).toThrow(TypeError);
    expect(() => snapshot.users.push(snapshot.users[0])).toThrow(TypeError);
    expect(() => {
      snapshot.problemId = "changed";
    }).toThrow(TypeError);
    expect(() => snapshot.customTestCases.push({ input: {}, expectedOutput: 1 })).toThrow(
      TypeError,
    );
    expect(() => snapshot.gracePeriodTimers.delete("user")).toThrow(TypeError);
    expect(() => snapshot.gracePeriodTimers.clear()).toThrow(TypeError);
    expect(() => snapshot.createdAt.setTime(0)).toThrow(TypeError);
    expect(roomManager.getRoom(roomCode)?.problemId).toBeNull();
  });

  it.each([
    "setTime",
    "setFullYear",
    "setMonth",
    "setDate",
    "setHours",
    "setMinutes",
    "setSeconds",
    "setMilliseconds",
    "setUTCFullYear",
    "setUTCHours",
  ] as const)("blocks Date.%s on frozen values", (method) => {
    const date = deepFreeze(new Date(0));

    expect(() => date[method](1)).toThrow(TypeError);
    expect(date.getTime()).toBe(0);
  });

  it("blocks Map and Set writes on frozen values", () => {
    const frozen = deepFreeze({ map: new Map([["a", 1]]), set: new Set([{ id: 1 }]) });
    const [member] = frozen.set;

    expect(() => frozen.map.set("b", 2)).toThrow(TypeError);
    expect(() => frozen.map.delete("a")).toThrow(TypeError);
    expect(() => frozen.map.clear()).toThrow(TypeError);
    expect(() => frozen.set.add({ id: 2 })).toThrow(TypeError);
    expect(() => frozen.set.delete(member)).toThrow(TypeError);
    expect(() => frozen.set.clear()).toThrow(TypeError);
    expect(Object.isFrozen(member)).toBe(true);
    expect(frozen.map.size + frozen.set.size).toBe(2);
  });

  it("does not freeze the stored room", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const { roomCode } = await store.create("collaboration");
    await store.get(roomCode);

    const live = roomManager.getRoom(roomCode);
    expect(live && Object.isFrozen(live)).toBe(false);
  });

  it("runs each mutator twice and keeps only the second run", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const { roomCode } = await store.create("collaboration");
    let runs = 0;

    const result = await store.update(roomCode, (room) => {
      runs += 1;
      room.hintsUsed += 1;
      return runs;
    });

    expect(runs).toBe(2);
    expect(result).toBe(2);
    expect((await store.get(roomCode))?.hintsUsed).toBe(1);
  });

  it("hands frozen rooms to destroy checks", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const { roomCode } = await store.create("collaboration");

    const destroy = store.destroyIf(roomCode, (room) => {
      room.hintsUsed = 1;
      return true;
    });

    await expect(destroy).rejects.toThrow(TypeError);
    expect(await store.get(roomCode)).toBeDefined();
  });
});

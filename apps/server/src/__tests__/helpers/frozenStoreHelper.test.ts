import { afterEach, describe, expect, it } from "vitest";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import { wrapStoreForPurity } from "./frozenStoreHelper.js";

afterEach(() => roomManager.resetRooms());

describe("wrapStoreForPurity", () => {
  it("hands out frozen snapshots that throw when changed", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const { roomCode } = await store.create("collaboration");

    const snapshot = await store.get(roomCode);
    if (!snapshot) throw new Error("room missing");

    expect(() => {
      snapshot.problemId = "changed";
    }).toThrow(TypeError);
    expect(() => snapshot.customTestCases.push({ input: {}, expectedOutput: 1 })).toThrow(
      TypeError,
    );
    expect(() => snapshot.createdAt.setTime(0)).toThrow(TypeError);
    expect(() => snapshot.gracePeriodTimers.delete("user")).toThrow(TypeError);
    expect(() => snapshot.gracePeriodTimers.clear()).toThrow(TypeError);
    expect(roomManager.getRoom(roomCode)?.problemId).toBeNull();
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
});

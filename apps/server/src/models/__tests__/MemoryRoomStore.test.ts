import { describe, expect, it } from "vitest";
import { MemoryRoomStore } from "../MemoryRoomStore.js";
import { RoomCapacityError } from "../roomStoreErrors.js";
import { registerRoomStoreContract } from "./roomStoreContract.js";

registerRoomStoreContract("MemoryRoomStore", {
  makeStore: () => new MemoryRoomStore(),
  isolatesSnapshots: true,
});

async function listAll(store: MemoryRoomStore): Promise<string[]> {
  const codes: string[] = [];
  for await (const code of store.listCodes()) codes.push(code);
  return codes.sort();
}

describe("MemoryRoomStore", () => {
  it("refuses to create a room past its cap", async () => {
    const store = new MemoryRoomStore({ maxRooms: 1 });
    await store.create("collaboration");

    await expect(store.create("collaboration")).rejects.toBeInstanceOf(RoomCapacityError);
    expect(await store.count()).toBe(1);
  });

  it("creates rooms with the configured limits", async () => {
    const store = new MemoryRoomStore({
      roomOptions: { submissionLimit: 7, gracePeriodMs: 1_234 },
    });

    const room = await store.create("interview");

    expect(room.submissionLimit).toBe(7);
    expect(room.gracePeriodMs).toBe(1_234);
    expect((await store.get(room.roomCode))?.gracePeriodMs).toBe(1_234);
  });

  it("normalizes the room code on every call", async () => {
    const store = new MemoryRoomStore();
    const { roomCode } = await store.create("collaboration");
    const upper = roomCode.toUpperCase();

    await store.update(upper, (room) => {
      room.hintsUsed = 1;
    });

    expect((await store.get(upper))?.hintsUsed).toBe(1);
    expect(await store.touchMany([upper])).toEqual([true]);
    expect(await store.destroy(upper)).toBe(true);
  });

  it("lists every room once, even when a room is removed while listing", async () => {
    const store = new MemoryRoomStore();
    const codes = [
      (await store.create("collaboration")).roomCode,
      (await store.create("collaboration")).roomCode,
      (await store.create("interview")).roomCode,
    ];

    const seen: string[] = [];
    for await (const code of store.listCodes()) {
      seen.push(code);
      await store.destroy(code);
    }

    expect(seen.sort()).toEqual([...codes].sort());
    expect(await listAll(store)).toEqual([]);
  });

  it("reports which rooms exist when touched", async () => {
    const store = new MemoryRoomStore();
    const { roomCode } = await store.create("collaboration");

    expect(await store.touchMany([roomCode, "zzz-zzz", "not a code"])).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("keeps the room unchanged when a mutator throws after a partial change", async () => {
    const store = new MemoryRoomStore();
    const { roomCode } = await store.create("collaboration");

    await expect(
      store.update(roomCode, (room) => {
        room.problemId = "problem-1";
        throw new Error("mutator failed");
      }),
    ).rejects.toThrow("mutator failed");

    const stored = await store.get(roomCode);
    expect(stored?.problemId).toBeNull();
    expect(stored?.version).toBe(0);
  });
});

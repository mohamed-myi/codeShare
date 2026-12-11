import { describe, expect, it, vi } from "vitest";
import { MemoryRoomStore } from "../MemoryRoomStore.js";
import { observeRoomStore } from "../observedRoomStore.js";

function observed() {
  const observer = { onCreated: vi.fn(), onDestroyed: vi.fn() };
  const store = observeRoomStore(new MemoryRoomStore(), observer);
  return { store, observer };
}

describe("observeRoomStore", () => {
  it("reports each room it creates", async () => {
    const { store, observer } = observed();

    const room = await store.create("collaboration");

    expect(observer.onCreated).toHaveBeenCalledExactlyOnceWith(room.roomCode);
  });

  it("reports a destroy only when it removed a room, whichever method removed it", async () => {
    const { store, observer } = observed();
    const first = await store.create("collaboration");
    const second = await store.create("collaboration");

    await store.destroy(first.roomCode);
    await store.destroy(first.roomCode);
    await store.destroyIf(second.roomCode, () => false);
    await store.destroyIf(second.roomCode.toUpperCase(), () => true);

    expect(observer.onDestroyed.mock.calls).toEqual([[first.roomCode], [second.roomCode]]);
  });

  it("passes reads, writes and upkeep through to the store", async () => {
    const { store } = observed();
    const { roomCode } = await store.create("interview");

    await store.update(roomCode, (room) => {
      room.problemId = "problem-1";
    });
    const codes: string[] = [];
    for await (const code of store.listCodes()) codes.push(code);

    expect((await store.get(roomCode))?.problemId).toBe("problem-1");
    expect(await store.count()).toBe(1);
    expect(codes).toEqual([roomCode]);
    expect(await store.touchMany([roomCode, "zzz-zzz"])).toEqual([true, false]);
  });
});

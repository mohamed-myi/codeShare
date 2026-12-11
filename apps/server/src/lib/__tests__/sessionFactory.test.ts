import type { Socket } from "socket.io";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import { createStoreHandlerSession } from "../sessionFactory.js";

function socketFor(roomCode: unknown): Socket {
  return { id: "socket-1", data: { roomCode } } as unknown as Socket;
}

describe("createStoreHandlerSession", () => {
  afterEach(() => {
    roomManager.resetRooms();
  });

  it("returns the context, a room snapshot and the room code", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("interview");

    const session = await createStoreHandlerSession({
      socket: socketFor(roomCode),
      store,
      buildContext: () => ({ executionType: "run" as const }),
    });

    expect(session?.executionType).toBe("run");
    expect(session?.roomCode).toBe(roomCode);
    expect(session?.room.mode).toBe("interview");
    expect(session?.room).not.toBe(roomManager.getRoom(roomCode));
  });

  it("returns null when the room doesn't exist", async () => {
    const session = await createStoreHandlerSession({
      socket: socketFor("zzz-zzz"),
      store: new MemoryRoomStore({ cloneOnRead: true }),
      buildContext: () => ({}),
    });

    expect(session).toBeNull();
  });

  it("returns null when the socket has no room code", async () => {
    const session = await createStoreHandlerSession({
      socket: socketFor(undefined),
      store: new MemoryRoomStore({ cloneOnRead: true }),
      buildContext: () => ({}),
    });

    expect(session).toBeNull();
  });

  it("returns null when validateRoom rejects the room", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("collaboration");

    const session = await createStoreHandlerSession({
      socket: socketFor(roomCode),
      store,
      buildContext: () => ({}),
      validateRoom: (room) => room.problemId !== null,
    });

    expect(session).toBeNull();
  });

  it("updateRoom changes the stored room and returns the mutator's value", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("collaboration");
    const session = await createStoreHandlerSession({
      socket: socketFor(roomCode),
      store,
      buildContext: () => ({}),
    });
    if (!session) throw new Error("session missing");

    const used = await session.updateRoom((room) => {
      room.hintsUsed += 1;
      return room.hintsUsed;
    });

    expect(used).toBe(1);
    expect((await store.get(roomCode))?.hintsUsed).toBe(1);
    expect(session.room.hintsUsed).toBe(0);
  });

  it("updateRoom returns undefined after the room is destroyed", async () => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const { roomCode } = await store.create("collaboration");
    const session = await createStoreHandlerSession({
      socket: socketFor(roomCode),
      store,
      buildContext: () => ({}),
    });
    if (!session) throw new Error("session missing");
    await store.destroy(roomCode);

    expect(await session.updateRoom((room) => room.roomCode)).toBeUndefined();
  });
});

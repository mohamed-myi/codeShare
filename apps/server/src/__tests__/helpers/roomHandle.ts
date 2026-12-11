import type { RoomMode } from "@codeshare/shared";
import type { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";

/** A test's way to arrange and inspect a stored room. The store hands out copies only. */
export interface RoomHandle {
  readonly roomCode: string;
  /** Applies a change through the store, as a handler would. Returns the mutator's value. */
  edit<T>(mutate: (room: Room) => T): Promise<T>;
  /** A fresh copy of the stored room. Throws when the room is gone. */
  read(): Promise<Room>;
}

export function roomHandle(store: RoomStore, roomCode: string): RoomHandle {
  return {
    roomCode,
    edit: async <T>(mutate: (room: Room) => T): Promise<T> => {
      const changed = await store.update(roomCode, (room) => ({ value: mutate(room) }));
      if (!changed) throw new Error(`room ${roomCode} is gone`);
      return changed.value;
    },
    read: async () => {
      const room = await store.get(roomCode);
      if (!room) throw new Error(`room ${roomCode} is gone`);
      return room;
    },
  };
}

export async function createRoomHandle(store: RoomStore, mode: RoomMode): Promise<RoomHandle> {
  const { roomCode } = await store.create(mode);
  return roomHandle(store, roomCode);
}

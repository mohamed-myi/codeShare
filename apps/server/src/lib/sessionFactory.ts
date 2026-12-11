import type { Socket } from "socket.io";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";

export interface StoreSessionOptions<T> {
  socket: Socket;
  store: RoomStore;
  buildContext: () => T;
  validateRoom?: (room: Room) => boolean;
}

export type StoreHandlerSession<T> = T & {
  // Snapshot from when the session was created. Read later changes from updateRoom results.
  room: Room;
  roomCode: string;
  updateRoom<R>(mutate: (room: Room) => R): Promise<R | undefined>;
};

/** Reads the socket's room from the store and builds a handler session, or null without one. */
export async function createStoreHandlerSession<T>(
  options: StoreSessionOptions<T>,
): Promise<StoreHandlerSession<T> | null> {
  const roomCode: unknown = options.socket.data.roomCode;
  if (typeof roomCode !== "string") {
    return null;
  }

  const room = await options.store.get(roomCode);
  if (!room) {
    return null;
  }

  if (options.validateRoom && !options.validateRoom(room)) {
    return null;
  }

  const { store } = options;
  return {
    ...options.buildContext(),
    room,
    roomCode,
    updateRoom: (mutate) => store.update(roomCode, mutate),
  };
}

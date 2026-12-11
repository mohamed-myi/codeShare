import type { RoomMode } from "@codeshare/shared";
import { Room } from "./Room.js";
import { roomManager } from "./RoomManager.js";
import type { RoomStore } from "./RoomStore.js";

export interface MemoryRoomStoreOptions {
  // Hand out copies instead of the live rooms that roomManager.getRoom() returns.
  cloneOnRead?: boolean;
}

/**
 * RoomStore over roomManager. By default it hands out the live rooms, so handlers that still
 * call roomManager.getRoom() and handlers that use the store see the same objects. Only
 * `cloneOnRead` mode meets the snapshot part of the RoomStore contract.
 */
export class MemoryRoomStore implements RoomStore {
  private readonly cloneOnRead: boolean;

  constructor(options: MemoryRoomStoreOptions = {}) {
    this.cloneOnRead = options.cloneOnRead ?? false;
  }

  async create(mode: RoomMode): Promise<Room> {
    return this.read(roomManager.createRoom(mode));
  }

  async get(code: string): Promise<Room | undefined> {
    const room = roomManager.getRoom(code);
    return room ? this.read(room) : undefined;
  }

  async update<T>(code: string, mutate: (room: Room) => T): Promise<T | undefined> {
    const live = roomManager.getRoom(code);
    if (!live) return undefined;

    if (!this.cloneOnRead) {
      const result = mutate(live);
      live.version += 1;
      return result;
    }

    const draft = cloneRoom(live);
    const result = mutate(draft);
    draft.version = live.version + 1;
    const saved = cloneRoom(draft);
    // Timers aren't serialized, so the saved room keeps the live ones.
    saved.gracePeriodTimers = live.gracePeriodTimers;
    roomManager.replaceRoom(saved);
    return result;
  }

  async destroyIf(code: string, shouldDestroy: (room: Room) => boolean): Promise<boolean> {
    const live = roomManager.getRoom(code);
    if (!live || !shouldDestroy(this.read(live))) return false;
    roomManager.destroyRoom(code);
    return true;
  }

  async destroy(code: string): Promise<void> {
    roomManager.destroyRoom(code);
  }

  async count(): Promise<number> {
    return roomManager.getRoomCount();
  }

  private read(room: Room): Room {
    return this.cloneOnRead ? cloneRoom(room) : room;
  }
}

function cloneRoom(room: Room): Room {
  return Room.fromJSON(room.toJSON());
}

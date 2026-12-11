import type { RoomMode } from "@codeshare/shared";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { generateRoomCode, normalizeRoomCode } from "../lib/roomCode.js";
import { Room, type RoomOptions } from "./Room.js";

export class RoomCapacityError extends Error {
  constructor() {
    super("Maximum active rooms limit reached.");
    this.name = "RoomCapacityError";
  }
}

export interface RoomManagerConfig {
  maxActiveRooms?: number;
}

class RoomManagerSingleton {
  private rooms = new Map<string, Room>();
  private destroyListeners = new Set<(roomCode: string) => void>();
  private roomDefaults: RoomOptions = {};
  private maxActiveRooms = 500;

  createRoom(mode: RoomMode): Room {
    if (this.rooms.size >= this.maxActiveRooms) {
      throw new RoomCapacityError();
    }
    const activeCodes = new Set(this.rooms.keys());
    const roomCode = generateRoomCode(activeCodes);
    const room = new Room(roomCode, mode, this.roomDefaults);
    this.rooms.set(roomCode, room);
    appMetrics.roomsCreated.inc();
    return room;
  }

  configureDefaults(defaults: RoomOptions & RoomManagerConfig): void {
    this.roomDefaults = { ...defaults };
    if (defaults.maxActiveRooms !== undefined) {
      this.maxActiveRooms = defaults.maxActiveRooms;
    }
  }

  resetDefaults(): void {
    this.roomDefaults = {};
    this.maxActiveRooms = 500;
  }

  getRoom(roomCode: string): Room | undefined {
    return this.rooms.get(normalizeRoomCode(roomCode));
  }

  // Swaps in an updated copy. Fires no destroy listeners and changes no metrics.
  replaceRoom(room: Room): void {
    const roomCode = normalizeRoomCode(room.roomCode);
    if (!this.rooms.has(roomCode)) return;
    this.rooms.set(roomCode, room);
  }

  destroyRoom(roomCode: string): void {
    const normalizedRoomCode = normalizeRoomCode(roomCode);
    const room = this.rooms.get(normalizedRoomCode);
    if (!room) return;

    for (const [, timer] of room.gracePeriodTimers) {
      clearTimeout(timer);
    }
    room.gracePeriodTimers.clear();
    for (const listener of this.destroyListeners) {
      listener(normalizedRoomCode);
    }
    this.rooms.delete(normalizedRoomCode);
    appMetrics.roomsDestroyed.inc();
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getCapacitySnapshot(): { activeRooms: number; maxActiveRooms: number; roomCapacityUsed: number } {
    return {
      activeRooms: this.rooms.size,
      maxActiveRooms: this.maxActiveRooms,
      roomCapacityUsed: this.maxActiveRooms === 0 ? 1 : this.rooms.size / this.maxActiveRooms,
    };
  }

  roomCodes(): string[] {
    return [...this.rooms.keys()];
  }

  resetRooms(): void {
    const roomCodes = [...this.rooms.keys()];
    for (const roomCode of roomCodes) {
      this.destroyRoom(roomCode);
    }
  }

  onDestroy(listener: (roomCode: string) => void): () => void {
    this.destroyListeners.add(listener);
    return () => {
      this.destroyListeners.delete(listener);
    };
  }
}

export const roomManager = new RoomManagerSingleton();

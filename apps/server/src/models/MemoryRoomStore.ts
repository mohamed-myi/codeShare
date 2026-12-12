import type { RoomMode } from "@codeshare/shared";
import { generateRoomCode, normalizeRoomCode } from "../lib/roomCode.js";
import { type CreateRoomOptions, Room, type RoomOptions } from "./Room.js";
import type { ManagedRoomStore } from "./RoomStore.js";
import { encodeRoom } from "./redisRoomStore/storedRoom.js";
import { RoomCapacityError } from "./roomStoreErrors.js";

export interface MemoryRoomStoreOptions {
  /** Room cap for this process. Default 500. */
  maxRooms?: number;
  roomOptions?: RoomOptions;
}

const DEFAULT_MAX_ROOMS = 500;

/**
 * RoomStore in process memory, for STATE_STORE=memory and tests. Rooms are kept encoded the
 * way the Redis store keeps them: every read is a copy, a throwing mutator saves nothing, and
 * a result the Redis store would refuse is refused here with the same RoomStateInvalidError.
 */
export class MemoryRoomStore implements ManagedRoomStore {
  private readonly rooms = new Map<string, string>();
  private readonly maxRooms: number;
  private readonly roomOptions: RoomOptions;

  constructor(options: MemoryRoomStoreOptions = {}) {
    this.maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
    this.roomOptions = { ...options.roomOptions };
  }

  async create(mode: RoomMode, options: CreateRoomOptions = {}): Promise<Room> {
    if (this.rooms.size >= this.maxRooms) throw new RoomCapacityError(this.maxRooms);
    const code = generateRoomCode(new Set(this.rooms.keys()));
    const room = new Room(code, mode, this.roomOptions);
    room.hostDisplayName = options.hostDisplayName ?? null;
    const encoded = encodeRoom(room);
    this.rooms.set(code, encoded);
    return decodeRoom(encoded);
  }

  async get(code: string): Promise<Room | undefined> {
    const encoded = this.rooms.get(normalizeRoomCode(code));
    return encoded === undefined ? undefined : decodeRoom(encoded);
  }

  async update<T>(code: string, mutate: (room: Room) => T): Promise<T | undefined> {
    const key = normalizeRoomCode(code);
    const encoded = this.rooms.get(key);
    if (encoded === undefined) return undefined;
    const draft = decodeRoom(encoded);
    draft.version += 1;
    const value = mutate(draft);
    this.rooms.set(key, encodeRoom(draft));
    return value;
  }

  async destroyIf(code: string, shouldDestroy: (room: Room) => boolean): Promise<boolean> {
    const key = normalizeRoomCode(code);
    const encoded = this.rooms.get(key);
    if (encoded === undefined || !shouldDestroy(decodeRoom(encoded))) return false;
    return this.rooms.delete(key);
  }

  async destroy(code: string): Promise<boolean> {
    return this.rooms.delete(normalizeRoomCode(code));
  }

  async count(): Promise<number> {
    return this.rooms.size;
  }

  async *listCodes(): AsyncGenerator<string> {
    for (const code of [...this.rooms.keys()]) yield code;
  }

  /** Memory rooms don't expire, so this only reports which rooms still exist. */
  async touchMany(codes: readonly string[]): Promise<boolean[]> {
    return codes.map((code) => this.rooms.has(normalizeRoomCode(code)));
  }
}

function decodeRoom(encoded: string): Room {
  return Room.fromJSON(JSON.parse(encoded));
}

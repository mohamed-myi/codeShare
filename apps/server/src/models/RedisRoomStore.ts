import { setTimeout as sleep } from "node:timers/promises";
import { ROOM_CODE, type RoomMode, roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import { roomCodeLogFields } from "../lib/logger.js";
import type { RedisCommandClient } from "../lib/reliabilityStore.js";
import { generateRoomCode, normalizeRoomCode } from "../lib/roomCode.js";
import { type CreateRoomOptions, Room, type RoomOptions } from "./Room.js";
import type { RoomStore } from "./RoomStore.js";
import { RoomRedis, type StoredRoom } from "./redisRoomStore/roomRedis.js";
import {
  COMPARE_AND_SET_ROOM,
  CREATE_ROOM,
  DESTROY_ROOM,
  DESTROY_ROOM_IF_VERSION,
  TOUCH_ROOM,
} from "./redisRoomStore/scripts.js";
import { encodeRoom } from "./redisRoomStore/storedRoom.js";
import { ROOM_SCHEMA_VERSION } from "./roomSerialization.js";
import {
  RoomCapacityError,
  RoomCodeCollisionError,
  RoomSchemaTooNewError,
  RoomUpdateConflictError,
} from "./roomStoreErrors.js";

export interface RedisRoomStoreOptions {
  /** Shared command client; its owner connects and closes it. */
  client: RedisCommandClient;
  /** Deadline for each Redis call; see withDeadline. */
  commandTimeoutMs: number;
  keyPrefix: string;
  logger: Logger;
  /** Room cap shared by every instance on this key prefix. */
  maxRooms: number;
  /** Lifetime of a room after its last write; a backstop against leaked rooms. */
  roomTtlMs: number;
  roomOptions?: RoomOptions;
  /** Attempts for update and destroyIf when other writers win the compare-and-set. */
  maxUpdateAttempts?: number;
  /** Time after which update and destroyIf start no new attempt. Default UPDATE_BUDGET_MS. */
  updateBudgetMs?: number;
  /** Returns a code not in `tried`. Tests inject collisions here. */
  generateCode?: (tried: ReadonlySet<string>) => string;
  /** Clock for index expiry. Tests move it to simulate time passing. */
  now?: () => number;
}

/** One try of a conditional write: finished with a value, or retry, or the room is gone. */
type Attempt<T> = { kind: "done"; value: T } | { kind: "conflict" } | { kind: "missing" };

/**
 * Total time for one update or destroyIf. An attempt in flight when it ends still finishes
 * within its command deadlines.
 */
export const UPDATE_BUDGET_MS = 3_000;
const DEFAULT_MAX_UPDATE_ATTEMPTS = 20;
const BACKOFF_BASE_MS = 5;
const BACKOFF_CAP_MS = 100;
const DEFAULT_LIST_PAGE_SIZE = 100;

/**
 * RoomStore on Redis, shared by every instance. Each room is one hash with its version and
 * JSON; a sorted-set index of codes scored by expiry enforces the room cap.
 * Writes are Lua scripts. A deadline error leaves the outcome unknown, so it is never retried.
 */
export class RedisRoomStore implements RoomStore {
  private readonly options: RedisRoomStoreOptions;
  private readonly redis: RoomRedis;
  private readonly maxUpdateAttempts: number;
  private readonly updateBudgetMs: number;
  private readonly generateCode: (tried: ReadonlySet<string>) => string;
  private readonly now: () => number;

  constructor(options: RedisRoomStoreOptions) {
    this.options = options;
    this.redis = new RoomRedis(options);
    this.maxUpdateAttempts = options.maxUpdateAttempts ?? DEFAULT_MAX_UPDATE_ATTEMPTS;
    this.updateBudgetMs = options.updateBudgetMs ?? UPDATE_BUDGET_MS;
    this.generateCode = options.generateCode ?? ((tried) => generateRoomCode(new Set(tried)));
    this.now = options.now ?? Date.now;
  }

  async create(mode: RoomMode, options: CreateRoomOptions = {}): Promise<Room> {
    const tried = new Set<string>();
    for (let attempt = 1; attempt <= ROOM_CODE.MAX_RETRIES; attempt++) {
      const code = roomCodeSchema.parse(this.generateCode(tried));
      tried.add(code);
      const room = new Room(code, mode, this.options.roomOptions);
      room.hostDisplayName = options.hostDisplayName ?? null;
      const reply = await this.redis.run(CREATE_ROOM, code, [
        "0",
        String(ROOM_SCHEMA_VERSION),
        encodeRoom(room),
        String(this.options.roomTtlMs),
        String(this.options.maxRooms),
        String(this.now()),
        this.expiresAt(),
      ]);
      if (reply === 1) return room;
      if (reply === -1) throw new RoomCapacityError(this.options.maxRooms);
    }
    throw new RoomCodeCollisionError(ROOM_CODE.MAX_RETRIES);
  }

  async get(code: string): Promise<Room | undefined> {
    const normalized = validCode(code);
    if (!normalized) return undefined;
    return (await this.redis.read(normalized))?.room;
  }

  async update<T>(code: string, mutate: (room: Room) => T): Promise<T | undefined> {
    return this.retryOnConflict(code, async (normalized, stored) => {
      stored.room.version = stored.version + 1;
      const value = mutate(stored.room);
      const reply = await this.redis.run(COMPARE_AND_SET_ROOM, normalized, [
        String(stored.version),
        String(stored.room.version),
        String(ROOM_SCHEMA_VERSION),
        encodeRoom(stored.room),
        String(this.options.roomTtlMs),
        this.expiresAt(),
      ]);
      return attemptFromReply(reply, value);
    });
  }

  /** Deletes the room only if `shouldDestroy` passes on the version that is still stored. */
  async destroyIf(code: string, shouldDestroy: (room: Room) => boolean): Promise<boolean> {
    const destroyed = await this.retryOnConflict(code, async (normalized, stored) => {
      if (!shouldDestroy(stored.room)) return { kind: "done", value: false };
      const reply = await this.redis.run(DESTROY_ROOM_IF_VERSION, normalized, [
        String(stored.version),
      ]);
      return attemptFromReply(reply, true);
    });
    return destroyed ?? false;
  }

  async destroy(code: string): Promise<boolean> {
    const normalized = validCode(code);
    if (!normalized) return false;
    return (await this.redis.run(DESTROY_ROOM, normalized, [])) === 1;
  }

  async count(): Promise<number> {
    return this.redis.countLive(this.now());
  }

  /** Refreshes the TTL of a room without changing it. Returns false when the room is gone. */
  async touch(code: string): Promise<boolean> {
    const normalized = validCode(code);
    if (!normalized) return false;
    const reply = await this.redis.run(TOUCH_ROOM, normalized, [
      String(this.options.roomTtlMs),
      this.expiresAt(),
    ]);
    return reply === 1;
  }

  /**
   * Refreshes the TTLs of many rooms in one round trip. Results follow `codes`: false for a
   * room that is gone. Rejects if any call fails; the others may still have run.
   */
  async touchMany(codes: readonly string[]): Promise<boolean[]> {
    const ttlMs = String(this.options.roomTtlMs);
    const expiresAt = this.expiresAt();
    // Sent in the same tick, so node-redis pipelines them and they share one deadline.
    return Promise.all(
      codes.map(async (code) => {
        const normalized = validCode(code);
        if (!normalized) return false;
        return (await this.redis.run(TOUCH_ROOM, normalized, [ttlMs, expiresAt])) === 1;
      }),
    );
  }

  /** Codes of live rooms on every instance, read from the index a page at a time. */
  async *listCodes(options: { pageSize?: number } = {}): AsyncGenerator<string> {
    const now = this.now();
    // Bounded by the index size; ZSCAN can repeat entries while the index changes.
    const seen = new Set<string>();
    for await (const page of this.redis.scanIndex(options.pageSize ?? DEFAULT_LIST_PAGE_SIZE)) {
      for (const { code, expiresAt } of page) {
        if (expiresAt <= now || seen.has(code) || !validCode(code)) continue;
        seen.add(code);
        yield code;
      }
    }
  }

  /**
   * Reads, runs one attempt and retries conflicts with jittered backoff, until the attempt
   * limit or the time budget runs out. Redis errors aren't retried; they reject at once.
   */
  private async retryOnConflict<T>(
    code: string,
    attemptOnce: (normalized: string, stored: StoredRoom) => Promise<Attempt<T>>,
  ): Promise<T | undefined> {
    const normalized = validCode(code);
    if (!normalized) return undefined;
    const giveUpAt = performance.now() + this.updateBudgetMs;
    let attempt = 0;
    while (attempt < this.maxUpdateAttempts) {
      attempt += 1;
      const stored = await this.redis.read(normalized);
      if (!stored) return undefined;
      const outcome = await attemptOnce(normalized, stored);
      if (outcome.kind === "done") return outcome.value;
      if (outcome.kind === "missing") return undefined;
      const delayMs = backoffMs(attempt);
      if (performance.now() + delayMs >= giveUpAt) break;
      if (attempt < this.maxUpdateAttempts) await sleep(delayMs);
    }
    this.options.logger.warn(
      { event: "room_store_update_conflict", ...roomCodeLogFields(normalized), attempts: attempt },
      "Room write gave up after repeated conflicts",
    );
    throw new RoomUpdateConflictError(attempt);
  }

  private expiresAt(): string {
    return String(this.now() + this.options.roomTtlMs);
  }
}

/** Normalizes like the memory store; undefined for anything that isn't a room code. */
function validCode(code: string): string | undefined {
  const parsed = roomCodeSchema.safeParse(normalizeRoomCode(code));
  return parsed.success ? parsed.data : undefined;
}

/** Maps a conditional script's reply: 1 done, 0 version changed, -1 room gone. */
function attemptFromReply<T>(reply: number, value: T): Attempt<T> {
  if (reply === 1) return { kind: "done", value };
  if (reply === -2) throw new RoomSchemaTooNewError(ROOM_SCHEMA_VERSION);
  return reply === 0 ? { kind: "conflict" } : { kind: "missing" };
}

// Full jitter keeps concurrent writers from retrying in step.
function backoffMs(attempt: number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
  return Math.floor(Math.random() * ceiling);
}

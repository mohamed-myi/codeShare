import { setTimeout as sleep } from "node:timers/promises";
import { ROOM_CODE, type RoomMode, roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import { z } from "zod";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import { withDeadline } from "../lib/redis/deadline.js";
import type { RedisCommandClient } from "../lib/reliabilityStore.js";
import { generateRoomCode, normalizeRoomCode } from "../lib/roomCode.js";
import { Room, type RoomOptions } from "./Room.js";
import type { RoomStore } from "./RoomStore.js";
import { type LuaScript, runScript } from "./redisRoomStore/luaScript.js";
import {
  COMPARE_AND_SET_ROOM,
  CREATE_ROOM,
  DESTROY_ROOM,
  DISCARD_ROOM,
  READ_ROOM,
  TOUCH_ROOM,
} from "./redisRoomStore/scripts.js";
import { type DecodedRoom, decodeRoomReply, encodeRoom } from "./redisRoomStore/storedRoom.js";
import {
  RoomCapacityError,
  RoomCodeCollisionError,
  RoomStoreUnavailableError,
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
  maxUpdateAttempts?: number;
  /** Returns a code not in `tried`. Tests inject collisions here. */
  generateCode?: (tried: ReadonlySet<string>) => string;
  /** Clock for index expiry. Tests move it to simulate time passing. */
  now?: () => number;
}

interface StoredRoom {
  room: Room;
  version: number;
}

type WriteOutcome = "written" | "conflict" | "missing";

const DEFAULT_MAX_UPDATE_ATTEMPTS = 20;
const BACKOFF_BASE_MS = 5;
const BACKOFF_CAP_MS = 100;
const scriptReplySchema = z.number().int();

/**
 * RoomStore on Redis, shared by every instance. Each room is one hash with its version and
 * JSON; a sorted-set index of codes scored by expiry enforces the room cap.
 * Writes are Lua scripts. A deadline error leaves the outcome unknown, so it is never retried.
 */
export class RedisRoomStore implements RoomStore {
  private readonly options: RedisRoomStoreOptions;
  private readonly maxUpdateAttempts: number;
  private readonly generateCode: (tried: ReadonlySet<string>) => string;
  private readonly now: () => number;

  constructor(options: RedisRoomStoreOptions) {
    this.options = options;
    this.maxUpdateAttempts = options.maxUpdateAttempts ?? DEFAULT_MAX_UPDATE_ATTEMPTS;
    this.generateCode = options.generateCode ?? ((tried) => generateRoomCode(new Set(tried)));
    this.now = options.now ?? Date.now;
  }

  async create(mode: RoomMode): Promise<Room> {
    const tried = new Set<string>();
    for (let attempt = 1; attempt <= ROOM_CODE.MAX_RETRIES; attempt++) {
      const code = roomCodeSchema.parse(this.generateCode(tried));
      tried.add(code);
      const room = new Room(code, mode, this.options.roomOptions);
      const reply = await this.run(CREATE_ROOM, code, [
        "0",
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
    return (await this.read(normalized))?.room;
  }

  async update<T>(code: string, mutate: (room: Room) => T): Promise<T | undefined> {
    const normalized = validCode(code);
    if (!normalized) return undefined;
    for (let attempt = 1; attempt <= this.maxUpdateAttempts; attempt++) {
      const stored = await this.read(normalized);
      if (!stored) return undefined;
      const result = mutate(stored.room);
      const outcome = await this.compareAndSet(normalized, stored);
      if (outcome === "written") return result;
      if (outcome === "missing") return undefined;
      if (attempt < this.maxUpdateAttempts) await sleep(backoffMs(attempt));
    }
    this.options.logger.warn(
      {
        event: "room_store_update_conflict",
        ...roomCodeLogFields(normalized),
        attempts: this.maxUpdateAttempts,
      },
      "Room update gave up after repeated conflicts",
    );
    throw new RoomUpdateConflictError(this.maxUpdateAttempts);
  }

  async destroy(code: string): Promise<void> {
    const normalized = validCode(code);
    if (!normalized) return;
    await this.run(DESTROY_ROOM, normalized, []);
  }

  async count(): Promise<number> {
    const reply = await this.send(["ZCOUNT", this.indexKey(), `(${this.now()}`, "+inf"], "count");
    return parseReply(z.number().int().nonnegative(), reply, "count");
  }

  /** Refreshes the TTL of a room without changing it. Returns false when the room is gone. */
  async touch(code: string): Promise<boolean> {
    const normalized = validCode(code);
    if (!normalized) return false;
    const reply = await this.run(TOUCH_ROOM, normalized, [
      String(this.options.roomTtlMs),
      this.expiresAt(),
    ]);
    return reply === 1;
  }

  private async read(code: string): Promise<StoredRoom | undefined> {
    const reply = await this.call(READ_ROOM, [this.roomKey(code)], []);
    const decoded = decodeRoomReply(code, reply);
    if (!decoded) throw new RoomStoreUnavailableError(READ_ROOM.name);
    if (decoded.kind === "missing") return undefined;
    if (decoded.kind === "invalid") {
      await this.discardInvalid(code, decoded);
      return undefined;
    }
    return { room: decoded.room, version: decoded.version };
  }

  private async compareAndSet(code: string, stored: StoredRoom): Promise<WriteOutcome> {
    const nextVersion = stored.version + 1;
    stored.room.version = nextVersion;
    const reply = await this.run(COMPARE_AND_SET_ROOM, code, [
      String(stored.version),
      String(nextVersion),
      encodeRoom(stored.room),
      String(this.options.roomTtlMs),
      this.expiresAt(),
    ]);
    if (reply === 1) return "written";
    return reply === 0 ? "conflict" : "missing";
  }

  /** Logs and deletes a value that can't be read. Never throws: the room reads as missing. */
  private async discardInvalid(
    code: string,
    invalid: Extract<DecodedRoom, { kind: "invalid" }>,
  ): Promise<void> {
    const { raw } = invalid;
    const logFields = { ...roomCodeLogFields(code), reason: invalid.reason };
    this.options.logger.warn(
      {
        event: "room_store_value_invalid",
        ...logFields,
        issue_paths: invalid.issuePaths,
        value_bytes: Buffer.byteLength(raw.data),
      },
      "Invalid room value in Redis; deleting it",
    );
    try {
      await this.run(DISCARD_ROOM, code, [raw.type, raw.version, raw.data]);
    } catch (error) {
      this.options.logger.warn(
        { event: "room_store_value_discard_failed", ...logFields, ...redisErrorLogFields(error) },
        "Could not delete an invalid room value",
      );
    }
  }

  /** Runs a room script with the room key and index as KEYS and the code as ARGV[1]. */
  private async run(script: LuaScript, code: string, args: string[]): Promise<number> {
    const reply = await this.call(script, [this.roomKey(code), this.indexKey()], [code, ...args]);
    return parseReply(scriptReplySchema, reply, script.name);
  }

  private async call(script: LuaScript, keys: string[], args: string[]): Promise<unknown> {
    const { client, commandTimeoutMs: timeoutMs } = this.options;
    try {
      return await runScript({ client, script, keys, args, timeoutMs });
    } catch (error) {
      throw new RoomStoreUnavailableError(script.name, { cause: error });
    }
  }

  private async send(command: string[], operation: string): Promise<unknown> {
    const { client, commandTimeoutMs: timeoutMs } = this.options;
    try {
      return await withDeadline(client.sendCommand(command), { operation, timeoutMs });
    } catch (error) {
      throw new RoomStoreUnavailableError(operation, { cause: error });
    }
  }

  private expiresAt(): string {
    return String(this.now() + this.options.roomTtlMs);
  }

  private roomKey(code: string): string {
    return `${this.options.keyPrefix}room:${code}`;
  }

  private indexKey(): string {
    return `${this.options.keyPrefix}room-index`;
  }
}

/** Normalizes like roomManager; undefined for anything that isn't a room code. */
function validCode(code: string): string | undefined {
  const parsed = roomCodeSchema.safeParse(normalizeRoomCode(code));
  return parsed.success ? parsed.data : undefined;
}

function parseReply<T>(schema: z.ZodType<T>, reply: unknown, operation: string): T {
  const parsed = schema.safeParse(reply);
  if (!parsed.success) throw new RoomStoreUnavailableError(operation);
  return parsed.data;
}

// Full jitter keeps concurrent writers from retrying in step.
function backoffMs(attempt: number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
  return Math.floor(Math.random() * ceiling);
}

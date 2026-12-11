import type { Logger } from "pino";
import { z } from "zod";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import { withDeadline } from "../../lib/redis/deadline.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import type { Room } from "../Room.js";
import { ROOM_SCHEMA_VERSION } from "../roomSerialization.js";
import {
  RoomSchemaTooNewError,
  RoomStateInvalidError,
  RoomStoreUnavailableError,
} from "../roomStoreErrors.js";
import { type LuaScript, runScript } from "./luaScript.js";
import { DISCARD_ROOM, READ_ROOM } from "./scripts.js";
import { type DecodedRoom, decodeRoomReply } from "./storedRoom.js";

export interface RoomRedisOptions {
  client: RedisCommandClient;
  commandTimeoutMs: number;
  keyPrefix: string;
  logger: Logger;
}

export interface StoredRoom {
  room: Room;
  version: number;
}

export interface IndexEntry {
  code: string;
  expiresAt: number;
}

const scriptReplySchema = z.number().int();
const countReplySchema = z.number().int().nonnegative();
const scanReplySchema = z.tuple([z.string(), z.array(z.string())]);

/**
 * Redis access for room state: keys, scripts and reply checks. Every call has a deadline,
 * and every failure becomes a RoomStoreUnavailableError.
 */
export class RoomRedis {
  private readonly options: RoomRedisOptions;

  constructor(options: RoomRedisOptions) {
    this.options = options;
  }

  /**
   * Reads and validates a room. A damaged value is logged, deleted and reads as missing.
   * A value another release could have written is kept and rejects, so a rolling deploy
   * can't delete live rooms.
   */
  async read(code: string): Promise<StoredRoom | undefined> {
    const reply = await this.call(READ_ROOM, [this.roomKey(code)], []);
    const decoded = decodeRoomReply(code, reply);
    if (!decoded) throw new RoomStoreUnavailableError(READ_ROOM.name);
    switch (decoded.kind) {
      case "missing":
        return undefined;
      case "damaged":
        await this.discardDamaged(code, decoded);
        return undefined;
      case "rejected":
        this.logRejected(code, decoded);
        throw new RoomStateInvalidError(decoded.issuePaths);
      case "too_new":
        throw new RoomSchemaTooNewError(ROOM_SCHEMA_VERSION);
      case "room":
        return { room: decoded.room, version: decoded.version };
    }
  }

  /** Runs a room script with the room key and index as KEYS and the code as ARGV[1]. */
  async run(script: LuaScript, code: string, args: string[]): Promise<number> {
    const reply = await this.call(script, [this.roomKey(code), this.indexKey()], [code, ...args]);
    return parseReply(scriptReplySchema, reply, script.name);
  }

  /** Index entries that expire after `now`. */
  async countLive(now: number): Promise<number> {
    const reply = await this.send(["ZCOUNT", this.indexKey(), `(${now}`, "+inf"], "count");
    return parseReply(countReplySchema, reply, "count");
  }

  /** Every index entry, one ZSCAN page at a time. An entry may come more than once. */
  async *scanIndex(pageSize: number): AsyncGenerator<IndexEntry[]> {
    let cursor = "0";
    do {
      const command = ["ZSCAN", this.indexKey(), cursor, "COUNT", String(pageSize)];
      const [next, items] = parseReply(scanReplySchema, await this.send(command, "scan"), "scan");
      const page: IndexEntry[] = [];
      for (let index = 0; index + 1 < items.length; index += 2) {
        page.push({ code: items[index] ?? "", expiresAt: Number(items[index + 1]) });
      }
      yield page;
      cursor = next;
    } while (cursor !== "0");
  }

  private logRejected(code: string, rejected: Extract<DecodedRoom, { kind: "rejected" }>): void {
    this.options.logger.warn(
      {
        event: "room_store_value_rejected",
        ...roomCodeLogFields(code),
        reason: rejected.reason,
        issue_paths: rejected.issuePaths,
        value_bytes: rejected.dataBytes,
      },
      "Stored room fails this release's schema; kept until its TTL",
    );
  }

  private async discardDamaged(
    code: string,
    damaged: Extract<DecodedRoom, { kind: "damaged" }>,
  ): Promise<void> {
    const { raw } = damaged;
    const logFields = { ...roomCodeLogFields(code), reason: damaged.reason };
    this.options.logger.warn(
      {
        event: "room_store_value_invalid",
        ...logFields,
        value_bytes: Buffer.byteLength(raw.data),
      },
      "Damaged room value in Redis; deleting it",
    );
    try {
      await this.run(DISCARD_ROOM, code, [raw.type, raw.version, raw.schemaVersion, raw.data]);
    } catch (error) {
      this.options.logger.warn(
        { event: "room_store_value_discard_failed", ...logFields, ...redisErrorLogFields(error) },
        "Could not delete an invalid room value",
      );
    }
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

  private roomKey(code: string): string {
    return `${this.options.keyPrefix}room:${code}`;
  }

  private indexKey(): string {
    return `${this.options.keyPrefix}room-index`;
  }
}

function parseReply<T>(schema: z.ZodType<T>, reply: unknown, operation: string): T {
  const parsed = schema.safeParse(reply);
  if (!parsed.success) throw new RoomStoreUnavailableError(operation);
  return parsed.data;
}

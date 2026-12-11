import { RESP_TYPES } from "redis";
import { z } from "zod";
import type { RedisClients } from "./clients.js";
import { withDeadline } from "./deadline.js";

/** A room's saved Yjs state. Version 0 means no snapshot exists. */
export interface SnapshotRecord {
  readonly state: Buffer | null;
  readonly version: number;
}

export type SnapshotSaveResult =
  | { readonly saved: true; readonly version: number }
  | { readonly saved: false; readonly currentVersion: number };

export interface SnapshotSave {
  /** The version read before merging; the write only happens if it's still current. */
  expectedVersion: number;
  state: Uint8Array;
}

export interface YjsSnapshotStore {
  read(roomCode: string): Promise<SnapshotRecord>;
  /** Compare-and-set on the version, so a late or concurrent save never drops another's edits. */
  save(roomCode: string, snapshot: SnapshotSave): Promise<SnapshotSaveResult>;
  remove(roomCode: string): Promise<void>;
  acquireLease(roomCode: string, token: string): Promise<boolean>;
  /** Deletes the lease only while it still holds this token. */
  releaseLease(roomCode: string, token: string): Promise<void>;
}

export interface YjsSnapshotStoreOptions {
  clients: RedisClients;
  keyPrefix: string;
  ttlMs: number;
  leaseMs: number;
}

const SAVE_SCRIPT = `
local current = tonumber(redis.call("HGET", KEYS[1], "version") or "0")
if current ~= tonumber(ARGV[1]) then
  return {0, current}
end
redis.call("HSET", KEYS[1], "version", current + 1, "state", ARGV[2])
redis.call("PEXPIRE", KEYS[1], ARGV[3])
return {1, current + 1}
`;

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const saveReplySchema = z.tuple([z.union([z.literal(0), z.literal(1)]), z.number().int().min(0)]);
const versionSchema = z.coerce.number().int().min(0);

export function snapshotKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}ydoc:${roomCode}`;
}

export function switchLeaseKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}switch:${roomCode}`;
}

/** Stores each room's snapshot as a hash of `version` and `state` bytes. */
export function createYjsSnapshotStore(options: YjsSnapshotStoreOptions): YjsSnapshotStore {
  const { clients, keyPrefix } = options;
  const timeoutMs = clients.commandTimeoutMs;
  const binary = clients.command.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const deadline = <T>(operation: string, promise: Promise<T>) =>
    withDeadline(promise, { operation, timeoutMs });

  return {
    read: async (roomCode) => {
      const reply = await deadline(
        "HMGET",
        binary.hmGet(snapshotKey(keyPrefix, roomCode), ["version", "state"]),
      );
      const [version, state] = reply;
      return {
        state: state ?? null,
        version: version ? versionSchema.parse(version.toString()) : 0,
      };
    },
    save: async (roomCode, snapshot) => {
      const state = Buffer.from(
        snapshot.state.buffer,
        snapshot.state.byteOffset,
        snapshot.state.byteLength,
      );
      const reply = await deadline(
        "EVAL",
        clients.command.eval(SAVE_SCRIPT, {
          keys: [snapshotKey(keyPrefix, roomCode)],
          arguments: [String(snapshot.expectedVersion), state, String(options.ttlMs)],
        }),
      );
      const [saved, version] = saveReplySchema.parse(reply);
      return saved === 1 ? { saved: true, version } : { saved: false, currentVersion: version };
    },
    remove: async (roomCode) => {
      await deadline("DEL", clients.command.del(snapshotKey(keyPrefix, roomCode)));
    },
    acquireLease: async (roomCode, token) => {
      const reply = await deadline(
        "SET",
        clients.command.set(switchLeaseKey(keyPrefix, roomCode), token, {
          condition: "NX",
          expiration: { type: "PX", value: options.leaseMs },
        }),
      );
      return reply === "OK";
    },
    releaseLease: async (roomCode, token) => {
      await deadline(
        "EVAL",
        clients.command.eval(RELEASE_SCRIPT, {
          keys: [switchLeaseKey(keyPrefix, roomCode)],
          arguments: [token],
        }),
      );
    },
  };
}

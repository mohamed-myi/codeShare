import type { Logger } from "pino";
import { createLogger } from "../../lib/logger.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { RedisRoomStore, type RedisRoomStoreOptions } from "../../models/RedisRoomStore.js";

export const TEST_ROOM_TTL_MS = 60_000;
export const TEST_MAX_ROOMS = 50;
const silentLogger = createLogger("silent");

export function connectTestClients(
  url: string,
  options: { commandTimeoutMs?: number; logger?: Logger } = {},
): Promise<RedisClients> {
  return connectRedisClients({
    url,
    connectTimeoutMs: 1_000,
    commandTimeoutMs: options.commandTimeoutMs ?? 1_000,
    logger: options.logger ?? silentLogger,
  });
}

export type TestStoreOptions = Partial<Omit<RedisRoomStoreOptions, "client" | "keyPrefix">> & {
  keyPrefix: string;
};

/** A store on the clients' command connection, with test-sized limits. */
export function makeRedisRoomStore(
  clients: RedisClients,
  options: TestStoreOptions,
): RedisRoomStore {
  return new RedisRoomStore({
    client: clients.command,
    commandTimeoutMs: clients.commandTimeoutMs,
    logger: silentLogger,
    maxRooms: TEST_MAX_ROOMS,
    roomTtlMs: TEST_ROOM_TTL_MS,
    ...options,
  });
}

export function roomKey(keyPrefix: string, code: string): string {
  return `${keyPrefix}room:${code}`;
}

export function indexKey(keyPrefix: string): string {
  return `${keyPrefix}room-index`;
}

/** Deletes every key under a test's unique prefix. */
export async function deleteKeysUnder(clients: RedisClients, keyPrefix: string): Promise<void> {
  const keys = await clients.command.keys(`${keyPrefix}*`);
  if (keys.length > 0) await clients.command.del(keys);
}

/** Reads the stored room counter that the concurrency tests increment. */
export async function storedHintsUsed(store: RedisRoomStore, code: string): Promise<number> {
  const room = await store.get(code);
  if (!room) throw new Error("room missing");
  return room.hintsUsed;
}

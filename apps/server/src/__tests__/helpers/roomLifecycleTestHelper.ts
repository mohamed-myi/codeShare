import { Writable } from "node:stream";
import type { EventRejectedPayload, UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Socket as ClientSocket } from "socket.io-client";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "./frozenStoreHelper.js";

export interface StoreVariant {
  name: string;
  make: () => RoomStore;
}

/** Store setups the lifecycle tests run against. Each adds a pause before store calls. */
export const LIFECYCLE_STORE_VARIANTS: StoreVariant[] = [
  {
    name: "live MemoryRoomStore with the purity wrapper",
    make: () => withLatency(wrapStoreForPurity(new MemoryRoomStore())),
  },
  {
    name: "MemoryRoomStore with cloneOnRead",
    make: () => withLatency(new MemoryRoomStore({ cloneOnRead: true })),
  },
  {
    name: "MemoryRoomStore with cloneOnRead and the purity wrapper",
    make: () => withLatency(wrapStoreForPurity(new MemoryRoomStore({ cloneOnRead: true }))),
  },
];

/**
 * Yields to the event loop before each read and write, so concurrent requests interleave the
 * way they would against a networked store. Snapshots from get are taken before the pause.
 */
export function withLatency(store: RoomStore): RoomStore {
  const pause = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    create: (mode) => store.create(mode),
    get: async (code) => {
      const room = await store.get(code);
      await pause();
      return room;
    },
    update: async (code, mutate) => {
      await pause();
      return store.update(code, mutate);
    },
    destroyIf: async (code, shouldDestroy) => {
      await pause();
      return store.destroyIf(code, shouldDestroy);
    },
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
  };
}

export type JoinResult =
  | { kind: "joined"; payload: UserJoinedPayload }
  | { kind: "full" }
  | { kind: "rejected"; reason: string };

/** Resolves with the server's answer to this client's pending user:join. */
export function nextJoinResult(client: ClientSocket, timeoutMs = 3000): Promise<JoinResult> {
  return new Promise<JoinResult>((resolve, reject) => {
    const finish = (result: JoinResult) => {
      cleanup();
      resolve(result);
    };
    // Presence broadcasts for other users carry no reconnect token.
    const onJoined = (payload: UserJoinedPayload) => {
      if (payload.reconnectToken) finish({ kind: "joined", payload });
    };
    const onFull = () => finish({ kind: "full" });
    const onRejected = (payload: EventRejectedPayload) =>
      finish({ kind: "rejected", reason: payload.reason });
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`No join result after ${timeoutMs}ms`));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      client.off(SocketEvents.USER_JOINED, onJoined);
      client.off(SocketEvents.ROOM_FULL, onFull);
      client.off(SocketEvents.EVENT_REJECTED, onRejected);
    };
    client.on(SocketEvents.USER_JOINED, onJoined);
    client.on(SocketEvents.ROOM_FULL, onFull);
    client.on(SocketEvents.EVENT_REJECTED, onRejected);
  });
}

/** Counts how many times a client receives an event. */
export function countEvents(client: ClientSocket, event: string): () => number {
  let count = 0;
  client.on(event, () => {
    count += 1;
  });
  return () => count;
}

export interface CapturedLogs {
  logger: Logger;
  entries: () => Array<Record<string, unknown>>;
}

/** A logger that keeps its JSON lines in memory. */
export function captureLogs(): CapturedLogs {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger("debug", { environment: "test", stream });
  return {
    logger,
    entries: () =>
      lines
        .join("")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

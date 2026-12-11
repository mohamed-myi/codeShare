import { EventEmitter } from "node:events";
import http from "node:http";
import type { Logger } from "pino";
import WebSocket from "ws";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { Room } from "../../models/Room.js";
import { setupYjsServer, type YjsRedisOptions } from "../../ws/yjs.js";
import { listenOnLocalhost, TEST_HOST } from "./networkTestHelper.js";

export const TEST_ROOM = "abc-def";
export const TEST_TOKEN = "yjs-test-token";

export interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

export function deferred(): Deferred {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export interface YjsInstanceOptions {
  redisUrl: string;
  keyPrefix: string;
  logger: Logger;
  commandTimeoutMs?: number;
  maxDocBytes?: number;
  redis?: Partial<Omit<YjsRedisOptions, "clients" | "keyPrefix">>;
}

/** One simulated server instance: its own Redis clients, Yjs registry and WebSocket port. */
export interface YjsTestInstance {
  readonly url: string;
  readonly server: ReturnType<typeof setupYjsServer>;
  readonly httpServer: http.Server;
  readonly clients: RedisClients;
  /** Fires this instance's room destroy event, as its room store would. */
  destroyRoom(roomCode: string): void;
  close(): Promise<void>;
}

export async function startYjsInstance(options: YjsInstanceOptions): Promise<YjsTestInstance> {
  const clients = await connectRedisClients({
    url: options.redisUrl,
    connectTimeoutMs: 1_000,
    commandTimeoutMs: options.commandTimeoutMs ?? 1_000,
    logger: options.logger,
  });
  const destroyEvents = new EventEmitter();
  const testRoom = new Room(TEST_ROOM, "collaboration");
  const server = setupYjsServer(options.logger, {
    maxDocBytes: options.maxDocBytes,
    redis: { clients, keyPrefix: options.keyPrefix, snapshotTtlMs: 60_000, ...options.redis },
    onRoomDestroy: (listener) => {
      destroyEvents.on("destroy", listener);
      return () => destroyEvents.off("destroy", listener);
    },
    roomStore: { get: async (code) => (code === TEST_ROOM ? testRoom : undefined) },
  });
  const httpServer = http.createServer();
  httpServer.on("upgrade", (req, socket, head) => {
    server.wss.handleUpgrade(req, socket, head, (ws) => server.wss.emit("connection", ws, req));
  });
  const port = await listenOnLocalhost(httpServer);
  return {
    url: `ws://${TEST_HOST}:${port}`,
    httpServer,
    server,
    clients,
    destroyRoom: (roomCode) => destroyEvents.emit("destroy", roomCode),
    close: async () => {
      for (const client of server.wss.clients) client.terminate();
      await server.registry.close();
      await new Promise<void>((resolve) => server.wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await clients.close();
    },
  };
}

export interface YjsTestClient {
  readonly doc: Y.Doc;
  readonly provider: WebsocketProvider;
  destroy(): void;
}

export function connectYjsClient(url: string, roomCode = TEST_ROOM): YjsTestClient {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(url, roomCode, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    params: { token: TEST_TOKEN },
    disableBc: true,
  });
  return {
    doc,
    provider,
    destroy: () => {
      provider.destroy();
      doc.destroy();
    },
  };
}

export function textOf(doc: Y.Doc | undefined): string {
  return doc?.getText("monaco").toString() ?? "";
}

import http from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { type Socket as ClientSocket, io as ioClient } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { registerUpgradeHandler } from "../../ws/upgrade.js";
import { setupYjsServer } from "../../ws/yjs.js";
import { listenOnLocalhost, TEST_HOST } from "../helpers/networkTestHelper.js";

const logger = createLogger("silent");

interface TestEnv {
  httpServer: http.Server;
  io: SocketIOServer;
  port: number;
  getDoc: (roomCode: string) => Y.Doc | undefined;
  cleanup: () => Promise<void>;
}

// The rooms each test creates; the servers read them through this store.
let rooms: MemoryRoomStore;

beforeEach(() => {
  rooms = new MemoryRoomStore();
});

async function createFullServer(
  roomStore: Pick<RoomStore, "get"> = rooms,
  allowedOrigins?: string[],
): Promise<TestEnv> {
  const httpServer = http.createServer();
  const io = new SocketIOServer({
    path: "/ws/socket",
    cors: { origin: "*" },
    serveClient: false,
  });
  io.attach(httpServer, { path: "/ws/socket" });
  setupSocketIO(io, logger, { roomStore: rooms });

  const { wss, getDoc } = setupYjsServer(logger, { onRoomDestroy: () => () => {} });

  // Remove Socket.io's default upgrade listener so we control routing
  httpServer.removeAllListeners("upgrade");
  registerUpgradeHandler(httpServer, { yjsWss: wss, io, logger, roomStore, allowedOrigins });

  const port = await listenOnLocalhost(httpServer);

  return {
    httpServer,
    io,
    port,
    getDoc,
    cleanup: async () => {
      io.disconnectSockets(true);
      await new Promise<void>((r) => io.close(() => r()));
      wss.close();
      await new Promise<void>((r) => httpServer.close(() => r()));
    },
  };
}

describe("HTTP upgrade routing", () => {
  let env: TestEnv | undefined;
  const cleanups: (() => void)[] = [];

  afterEach(async () => {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
    if (env) {
      await env.cleanup();
      env = undefined;
    }
  });

  async function createTestRoom(): Promise<{ roomCode: string; yjsToken: string }> {
    const room = await rooms.create("collaboration");
    return { roomCode: room.roomCode, yjsToken: room.yjsToken };
  }

  it("routes /ws/yjs to y-websocket server (Yjs sync works)", async () => {
    env = await createFullServer();
    const { roomCode, yjsToken } = await createTestRoom();

    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://${TEST_HOST}:${env.port}/ws/yjs`, roomCode, doc, {
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      params: { token: yjsToken },
    });
    cleanups.push(() => {
      provider.destroy();
      doc.destroy();
    });

    await new Promise<void>((resolve) => {
      if (provider.synced) return resolve();
      provider.on("sync", (synced: boolean) => {
        if (synced) resolve();
      });
    });

    doc.getText("monaco").insert(0, "upgrade-test");
    await new Promise((r) => setTimeout(r, 100));

    expect(doc.getText("monaco").toString()).toBe("upgrade-test");
  });

  it("keys the server-side Yjs doc by room code for /ws/yjs/<roomCode>", async () => {
    env = await createFullServer();
    const { roomCode, yjsToken } = await createTestRoom();

    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://${TEST_HOST}:${env.port}/ws/yjs`, roomCode, doc, {
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      params: { token: yjsToken },
    });
    cleanups.push(() => {
      provider.destroy();
      doc.destroy();
    });

    await new Promise<void>((resolve) => {
      if (provider.synced) return resolve();
      provider.on("sync", (synced: boolean) => {
        if (synced) resolve();
      });
    });

    doc.getText("monaco").insert(0, "server-readable");
    await new Promise((r) => setTimeout(r, 100));

    expect(env.getDoc(roomCode)?.getText("monaco").toString()).toBe("server-readable");
    expect(env.getDoc("ws")).toBeUndefined();
  });

  it("routes /ws/socket to Socket.io server (connection works)", async () => {
    env = await createFullServer();

    const client: ClientSocket = ioClient(`http://${TEST_HOST}:${env.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: "abc-xyz" },
    });
    cleanups.push(() => client.disconnect());

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Socket.io connect timeout")), 3000);
      client.on("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      client.on("connect_error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    expect(client.connected).toBe(true);
  });

  it("destroys socket for unknown path /ws/unknown", async () => {
    env = await createFullServer();

    const ws = new WebSocket(`ws://${TEST_HOST}:${env.port}/ws/unknown`);
    cleanups.push(() => {
      if (ws.readyState === WebSocket.OPEN) ws.close();
    });

    const result = await new Promise<string>((resolve) => {
      ws.on("error", () => resolve("error"));
      ws.on("close", () => resolve("closed"));
      ws.on("open", () => resolve("open"));
    });

    expect(result).not.toBe("open");
  });

  it("destroys socket for root path /", async () => {
    env = await createFullServer();

    const ws = new WebSocket(`ws://${TEST_HOST}:${env.port}/`);
    cleanups.push(() => {
      if (ws.readyState === WebSocket.OPEN) ws.close();
    });

    const result = await new Promise<string>((resolve) => {
      ws.on("error", () => resolve("error"));
      ws.on("close", () => resolve("closed"));
      ws.on("open", () => resolve("open"));
    });

    expect(result).not.toBe("open");
  });

  /** The HTTP status the server answers a Yjs upgrade with, or "open" if a WebSocket opened. */
  function upgradeOutcome(path: string, origin?: string): Promise<number | "open"> {
    const ws = new WebSocket(`ws://${TEST_HOST}:${env?.port}${path}`, { origin });
    cleanups.push(() => ws.terminate());
    return new Promise((resolve) => {
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve("open"));
      ws.on("error", () => {});
    });
  }

  it("opens a Yjs WebSocket for the room's current token", async () => {
    env = await createFullServer();
    const { roomCode, yjsToken } = await createTestRoom();

    expect(await upgradeOutcome(`/ws/yjs/${roomCode}?token=${yjsToken}`)).toBe("open");
  });

  it.each([
    ["no token", (roomCode: string) => `/ws/yjs/${roomCode}`],
    ["a wrong token", (roomCode: string) => `/ws/yjs/${roomCode}?token=${"0".repeat(32)}`],
    ["a room that doesn't exist", () => `/ws/yjs/nop-nop?token=${"0".repeat(32)}`],
    ["a malformed room code", () => `/ws/yjs/not%20a%20room?token=${"0".repeat(32)}`],
  ])("answers a Yjs upgrade with %s with 401 and opens no WebSocket", async (_label, path) => {
    env = await createFullServer();
    const { roomCode } = await createTestRoom();

    expect(await upgradeOutcome(path(roomCode))).toBe(401);
  });

  it("answers a Yjs upgrade with 503 and opens no WebSocket when the room store fails", async () => {
    let reads = 0;
    env = await createFullServer({
      get: () => {
        reads += 1;
        return Promise.reject(new Error("store unavailable"));
      },
    });
    const { roomCode, yjsToken } = await createTestRoom();

    expect(await upgradeOutcome(`/ws/yjs/${roomCode}?token=${yjsToken}`)).toBe(503);
    expect(reads).toBe(1);
  });

  it("answers a Yjs upgrade from a disallowed origin with 403 before reading the room", async () => {
    const get = vi.spyOn(rooms, "get");
    env = await createFullServer(rooms, ["http://localhost:5173"]);
    const { roomCode, yjsToken } = await createTestRoom();
    const path = `/ws/yjs/${roomCode}?token=${yjsToken}`;

    expect(await upgradeOutcome(path, "https://evil.example")).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect(await upgradeOutcome(path, "http://localhost:5173")).toBe("open");
  });
});

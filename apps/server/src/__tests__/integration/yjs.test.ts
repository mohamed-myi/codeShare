import http from "node:http";
import * as encoding from "lib0/encoding";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as syncProtocol from "y-protocols/sync.js";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import type { RoomDestroyListener } from "../../lib/roomClosures.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { observeRoomStore } from "../../models/observedRoomStore.js";
import { Room } from "../../models/Room.js";
import { setupYjsServer } from "../../ws/yjs.js";
import { listenOnLocalhost, TEST_HOST } from "../helpers/networkTestHelper.js";
import { waitForSharedCode } from "../helpers/yjsTestHelper.js";

type YDoc = import("yjs").Doc;
type YWebsocketProvider = import("y-websocket").WebsocketProvider;

const logger = createLogger("silent");

// Stands in for this instance's room cleanup: a removal tells every listener.
const destroyListeners = new Set<RoomDestroyListener>();
const rooms = observeRoomStore(new MemoryRoomStore(), {
  onCreated: () => {},
  onDestroyed: (code) => {
    for (const listener of destroyListeners) listener(code);
  },
});

async function startServer(options: Partial<Parameters<typeof setupYjsServer>[1]> = {}): Promise<{
  httpServer: http.Server;
  port: number;
  getDoc: (room: string) => YDoc | undefined;
  cleanup: () => Promise<void>;
}> {
  const httpServer = http.createServer();
  const { wss, getDoc } = setupYjsServer(logger, {
    onRoomDestroy: (listener) => {
      destroyListeners.add(listener);
      return () => destroyListeners.delete(listener);
    },
    ...options,
  });

  httpServer.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  const port = await listenOnLocalhost(httpServer);

  return {
    httpServer,
    port,
    getDoc,
    cleanup: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

function createYjsClient(
  port: number,
  roomName: string,
  token?: string,
): { doc: YDoc; provider: YWebsocketProvider } {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://${TEST_HOST}:${port}`, roomName, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    ...(token ? { params: { token } } : {}),
  });
  return { doc, provider };
}

async function waitForSync(provider: YWebsocketProvider): Promise<void> {
  await vi.waitFor(() => expect(provider.synced).toBe(true));
}

describe("y-websocket server", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const providers: YWebsocketProvider[] = [];
  const createdRoomCodes: string[] = [];

  it("observes empty code when the observer sends a browser origin", async () => {
    const origin = "http://client.test";
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();
    await expect(
      waitForSharedCode({
        url: `ws://${TEST_HOST}:${server.port}`,
        roomCode,
        token: yjsToken,
        origin,
        code: "",
      }),
    ).resolves.toBeUndefined();
  });

  it("times out and disposes an observer when the expected code never arrives", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();
    await expect(
      waitForSharedCode({
        url: `ws://${TEST_HOST}:${server.port}`,
        roomCode,
        token: yjsToken,
        code: "missing",
        timeoutMs: 100,
      }),
    ).rejects.toThrow("Timed out");
  });

  it("observes server-acknowledged editor updates without a fixed delay", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();
    const client = createYjsClient(server.port, roomCode, yjsToken);
    providers.push(client.provider);
    const observed = waitForSharedCode({
      url: `ws://${TEST_HOST}:${server.port}`,
      roomCode,
      token: yjsToken,
      code: "updated",
    });
    await waitForSync(client.provider);
    client.doc.getText("monaco").insert(0, "updated");
    await expect(observed).resolves.toBeUndefined();
  });

  afterEach(async () => {
    for (const p of providers) {
      p.destroy();
      p.doc.destroy();
    }
    providers.length = 0;
    for (const code of createdRoomCodes) {
      await rooms.destroy(code);
    }
    createdRoomCodes.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  async function createTestRoom(): Promise<{ roomCode: string; yjsToken: string }> {
    const room = await rooms.create("collaboration");
    createdRoomCodes.push(room.roomCode);
    return { roomCode: room.roomCode, yjsToken: room.yjsToken };
  }

  it("two clients with same roomName and valid token share a document", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const c1 = createYjsClient(server.port, roomCode, yjsToken);
    const c2 = createYjsClient(server.port, roomCode, yjsToken);
    providers.push(c1.provider, c2.provider);

    await Promise.all([waitForSync(c1.provider), waitForSync(c2.provider)]);

    c1.doc.getText("monaco").insert(0, "hello");

    await vi.waitFor(() => expect(c2.doc.getText("monaco").toString()).toBe("hello"));
  });

  it("two clients with different roomNames have isolated documents", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const roomA = await createTestRoom();
    const roomB = await createTestRoom();

    const c1 = createYjsClient(server.port, roomA.roomCode, roomA.yjsToken);
    const c2 = createYjsClient(server.port, roomB.roomCode, roomB.yjsToken);
    providers.push(c1.provider, c2.provider);

    await Promise.all([waitForSync(c1.provider), waitForSync(c2.provider)]);

    c1.doc.getText("monaco").insert(0, "room-a-text");

    await vi.waitFor(() =>
      expect(server.getDoc(roomA.roomCode)?.getText("monaco").toString()).toBe("room-a-text"),
    );
    expect(server.getDoc(roomB.roomCode)?.getText("monaco").toString()).toBe("");
    expect(c2.doc.getText("monaco").toString()).toBe("");
  });

  it("server maintains a Y.Doc per room accessible for reading", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const c1 = createYjsClient(server.port, roomCode, yjsToken);
    providers.push(c1.provider);

    await waitForSync(c1.provider);

    c1.doc.getText("monaco").insert(0, "server-readable");

    await vi.waitFor(() =>
      expect(server.getDoc(roomCode)?.getText("monaco").toString()).toBe("server-readable"),
    );
    const serverDoc = server.getDoc(roomCode);
    expect(serverDoc).toBeDefined();
    expect(serverDoc?.getText("monaco").toString()).toBe("server-readable");
  });

  it("destroys the Yjs doc when the owning room is destroyed", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const client = createYjsClient(server.port, roomCode, yjsToken);
    providers.push(client.provider);

    await waitForSync(client.provider);
    client.doc.getText("monaco").insert(0, "ephemeral");
    await vi.waitFor(() =>
      expect(server.getDoc(roomCode)?.getText("monaco").toString()).toBe("ephemeral"),
    );

    expect(server.getDoc(roomCode)).toBeDefined();

    await rooms.destroy(roomCode);
    // Remove from our tracking since we just destroyed it
    createdRoomCodes.splice(createdRoomCodes.indexOf(roomCode), 1);

    expect(server.getDoc(roomCode)).toBeUndefined();
  });

  it("rejects oversized websocket messages", async () => {
    const server = await startServer({
      maxMessageBytes: 32,
    });
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const ws = new WebSocket(`ws://${TEST_HOST}:${server.port}/${roomCode}?token=${yjsToken}`);

    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", (error) => reject(error));
    });

    ws.on("error", () => {});
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    ws.send(Buffer.alloc(128, 1));
    const closeCode = await closed;

    expect(closeCode).toBe(1009);
  });

  it("rejects malformed Yjs protocol messages", async () => {
    const server = await startServer();
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const ws = new WebSocket(`ws://${TEST_HOST}:${server.port}/${roomCode}?token=${yjsToken}`);

    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", (error) => reject(error));
    });

    ws.on("error", () => {});
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    ws.send(Buffer.from([0xff]));
    const closeCode = await closed;

    expect(closeCode).toBe(1003);
  });

  it("rejects document updates that exceed the configured max document size", async () => {
    const server = await startServer({
      maxDocBytes: 64,
    });
    cleanup = server.cleanup;
    const { roomCode, yjsToken } = await createTestRoom();

    const ws = new WebSocket(`ws://${TEST_HOST}:${server.port}/${roomCode}?token=${yjsToken}`);

    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", (error) => reject(error));
    });

    const doc = new Y.Doc();
    doc.getText("monaco").insert(0, "x".repeat(512));

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    doc.destroy();

    ws.on("error", () => {});
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    ws.send(Buffer.from(encoding.toUint8Array(encoder)));
    const closeCode = await closed;

    expect(closeCode).toBe(1009);
  });
});

describe("server readers of room docs", () => {
  const room = new Room("abc-def", "collaboration");

  async function readWith(get: () => Promise<Room | undefined>, roomCode: string) {
    const server = setupYjsServer(logger, { roomStore: { get }, onRoomDestroy: () => () => {} });
    try {
      return await server.docs.loadDoc(roomCode);
    } finally {
      await server.registry.close();
      server.wss.close();
    }
  }

  it("loads the doc of a room the store has", async () => {
    await expect(readWith(async () => room, "ABC-DEF")).resolves.toBeInstanceOf(Y.Doc);
  });

  it("refuses a room the store doesn't have", async () => {
    await expect(readWith(async () => undefined, "abc-def")).rejects.toMatchObject({
      name: "DocUnavailableError",
      reason: "room_not_found",
    });
  });

  it("reports the doc unavailable when the store read fails", async () => {
    const storeDown = async (): Promise<Room | undefined> => {
      throw new Error("store down");
    };
    await expect(readWith(storeDown, "abc-def")).rejects.toMatchObject({
      name: "DocUnavailableError",
      reason: "load_failed",
    });
  });
});

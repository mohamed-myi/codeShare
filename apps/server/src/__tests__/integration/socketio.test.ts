import http from "node:http";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { createSocketIOServer, SOCKET_IO_PATH, setupSocketIO } from "../../ws/socketio.js";
import { listenOnLocalhost } from "../helpers/networkTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");

describe("Socket.io server setup", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) {
      c.disconnect();
    }
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  it("accepts websocket connections and rejects HTTP long-polling", async () => {
    const httpServer = http.createServer();
    const io = createSocketIOServer({
      allowedOrigins: ["http://localhost:5173"],
      maxEventBytes: 16_384,
    });
    io.attach(httpServer, { path: SOCKET_IO_PATH });
    const port = await listenOnLocalhost(httpServer);
    cleanup = async () => {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    };

    const websocket = createTestClient(port, "abc-xyz");
    const polling = createTestClient(port, "abc-xyz", {
      transports: ["polling"],
      reconnection: false,
    });
    clients.push(websocket, polling);

    await waitForEvent(websocket, "connect");
    await waitForEvent(polling, "connect_error");
    expect(websocket.connected).toBe(true);
    expect(polling.connected).toBe(false);
  });

  it("accepts connection with roomCode query", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger);

    const client = createTestClient(server.port, "abc-xyz");
    clients.push(client);

    await waitForEvent(client, "connect");
    expect(client.connected).toBe(true);
  });

  it("rejects connection without roomCode", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger);

    const client = createTestClient(server.port, "");
    clients.push(client);

    const error = await waitForEvent<Error>(client, "connect_error");
    expect(error.message).toContain("roomCode");
    expect(error).toMatchObject({ data: { code: "unavailable" } });
    expect(client.active).toBe(false);
  });
  it("keeps retrying a transport failure", async () => {
    const server = await createTestServer();
    await server.cleanup();
    const client = createTestClient(server.port, "abc-xyz");
    clients.push(client);
    await waitForEvent(client, "connect_error");
    expect(client.active).toBe(true);
  });

  it("attaches roomCode to socket.data", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger);

    let capturedRoomCode: string | undefined;
    server.io.on("connection", (socket) => {
      capturedRoomCode = socket.data.roomCode;
    });

    const client = createTestClient(server.port, "abc-xyz");
    clients.push(client);

    await waitForEvent(client, "connect");
    // Give server a tick to process the connection event
    await new Promise((r) => setTimeout(r, 50));
    expect(capturedRoomCode).toBe("abc-xyz");
  });

  it("isolates clients with different roomCodes", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger);

    const client1 = createTestClient(server.port, "room-aaa");
    const client2 = createTestClient(server.port, "room-bbb");
    clients.push(client1, client2);

    await Promise.all([waitForEvent(client1, "connect"), waitForEvent(client2, "connect")]);

    expect(client1.connected).toBe(true);
    expect(client2.connected).toBe(true);

    // Verify they're independent connections
    expect(client1.id).not.toBe(client2.id);
  });

  it("rejects websocket connections after the per-ip connection limit is reached", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      rateLimits: {
        wsConnectionsPerMinute: 1,
      },
    });

    const client1 = createTestClient(server.port, "room-aaa");
    const client2 = createTestClient(server.port, "room-bbb");
    clients.push(client1, client2);

    await waitForEvent(client1, "connect");

    const error = await waitForEvent<Error>(client2, "connect_error");
    expect(error.message).toContain("Too many websocket connections");
    expect(error).toMatchObject({
      data: { code: "rate_limited", retryAfterSeconds: expect.any(Number) },
    });
    expect(client2.active).toBe(false);
  });

  it("rejects websocket connections from disallowed origins", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      allowedOrigins: ["http://localhost:5173"],
    });

    const client = createTestClient(server.port, "abcd-efgh", {
      extraHeaders: {
        origin: "https://evil.example",
      },
    });
    clients.push(client);

    const error = await waitForEvent<Error>(client, "connect_error");
    expect(error.message).toContain("Origin not allowed");
    expect(error).toMatchObject({ data: { code: "unavailable" } });
    expect(client.active).toBe(false);
  });

  it("accepts websocket connections from an allowed LAN origin", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      allowedOrigins: ["http://192.168.1.238:5173"],
    });

    const client = createTestClient(server.port, "abc-xyz", {
      extraHeaders: {
        origin: "http://192.168.1.238:5173",
      },
    });
    clients.push(client);

    await waitForEvent(client, "connect");
    expect(client.connected).toBe(true);
  });

  it("applies websocket connection limits using trusted proxy forwarded addresses", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      rateLimits: {
        wsConnectionsPerMinute: 1,
      },
      trustedProxyIps: ["127.0.0.1", "::1", "::ffff:127.0.0.1"],
    });

    const first = createTestClient(server.port, "room-aaa", {
      extraHeaders: {
        "x-forwarded-for": "203.0.113.10",
      },
    });
    const second = createTestClient(server.port, "room-bbb", {
      extraHeaders: {
        "x-forwarded-for": "203.0.113.10",
      },
    });
    clients.push(first, second);

    await waitForEvent(first, "connect");

    const error = await waitForEvent<Error>(second, "connect_error");
    expect(error.message).toContain("Too many websocket connections");
  });

  it("rejects the handshake when the connection limiter fails", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      ipRateLimiter: { consume: () => Promise.reject(new Error("redis unavailable")) },
    });
    const client = createTestClient(server.port, "room-aaa");
    clients.push(client);

    const error = await waitForEvent<Error>(client, "connect_error");

    expect(error.message).toBe("Connections are unavailable right now. Try again shortly.");
  });

  it("limits websocket connections by the last-hop IP when trusted proxy hops is set", async () => {
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      rateLimits: {
        wsConnectionsPerMinute: 1,
      },
      trustedProxyHops: 1,
    });
    const connectFrom = (roomCode: string, forwardedFor: string) => {
      const client = createTestClient(server.port, roomCode, {
        extraHeaders: { "x-forwarded-for": forwardedFor },
      });
      clients.push(client);
      return client;
    };

    await waitForEvent(connectFrom("room-aaa", "1.1.1.1, 203.0.113.10"), "connect");
    await waitForEvent(connectFrom("room-bbb", "1.1.1.1, 203.0.113.11"), "connect");
    const error = await waitForEvent<Error>(
      connectFrom("room-ccc", "9.9.9.9, 203.0.113.10"),
      "connect_error",
    );

    expect(error.message).toContain("Too many websocket connections");
  });
});

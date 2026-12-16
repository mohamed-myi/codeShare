import http from "node:http";
import { SocketEvents } from "@codeshare/shared";
import { Server as SocketIOServer } from "socket.io";
import { type Socket as ClientSocket, io as ioClient } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import {
  type AccessInviteRecord,
  type AccessSessionRecord,
  type AccessStore,
  createAccessService,
  createInviteCodeHash,
  createInviteLookupHash,
} from "../../services/AccessService.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { registerUpgradeHandler } from "../../ws/upgrade.js";
import { setupYjsServer } from "../../ws/yjs.js";
import { listenOnLocalhost, TEST_HOST } from "../helpers/networkTestHelper.js";

const logger = createLogger("silent");
const sessionSecret = "test-access-secret-that-is-long-enough";

class MemoryAccessStore implements AccessStore {
  invites: AccessInviteRecord[] = [
    {
      id: "invite-1",
      label: "Recruiter",
      codeHash: createInviteCodeHash("demo-code", "0123456789abcdef"),
      codeLookupHash: createInviteLookupHash("demo-code", sessionSecret),
      maxSessions: 3,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    },
  ];
  sessions: AccessSessionRecord[] = [];

  async listUsableInvites(): Promise<AccessInviteRecord[]> {
    return this.invites;
  }

  async findUsableInviteByLookupHash(codeLookupHash: string): Promise<AccessInviteRecord | null> {
    return this.invites.find((invite) => invite.codeLookupHash === codeLookupHash) ?? null;
  }

  async createSession(input: {
    inviteId: string;
    sessionTokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<AccessSessionRecord | null> {
    const invite = this.invites[0];
    const session: AccessSessionRecord = {
      id: `session-${this.sessions.length + 1}`,
      inviteId: input.inviteId,
      sessionTokenHash: input.sessionTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      inviteLabel: invite.label,
      inviteExpiresAt: invite.expiresAt,
      inviteRevokedAt: invite.revokedAt,
    };
    this.sessions.push(session);
    return session;
  }

  async findSessionById(sessionId: string): Promise<AccessSessionRecord | null> {
    return this.sessions.find((session) => session.id === sessionId) ?? null;
  }

  async revokeSession(sessionId: string, now: Date): Promise<void> {
    const session = this.sessions.find((candidate) => candidate.id === sessionId);
    if (session) session.revokedAt = now;
  }

  revokeFirstSession(): void {
    const session = this.sessions[0];
    if (session) session.revokedAt = new Date();
  }
}

async function createServer(options?: { accessRevalidationIntervalMs?: number }) {
  const roomStore = new MemoryRoomStore();
  const roomReads = vi.spyOn(roomStore, "get");
  const store = new MemoryAccessStore();
  const accessService = createAccessService({
    store,
    cookieName: "codeshare_access",
    sessionSecret,
    sessionTtlDays: 30,
    secureCookies: false,
  });
  const httpServer = http.createServer();
  const io = new SocketIOServer({
    path: "/ws/socket",
    cors: { origin: "*" },
    serveClient: false,
  });
  io.attach(httpServer, { path: "/ws/socket" });
  setupSocketIO(io, logger, {
    roomStore,
    accessService,
    accessRevalidationIntervalMs: options?.accessRevalidationIntervalMs,
  });

  const { wss } = setupYjsServer(logger, {
    accessService,
    accessRevalidationIntervalMs: options?.accessRevalidationIntervalMs,
    onRoomDestroy: () => () => {},
  });
  httpServer.removeAllListeners("upgrade");
  registerUpgradeHandler(httpServer, {
    yjsWss: wss,
    io,
    logger,
    roomStore,
    accessService,
  });
  const port = await listenOnLocalhost(httpServer);

  return {
    accessService,
    store,
    port,
    roomStore,
    roomReads,
    cleanup: async () => {
      io.disconnectSockets(true);
      await new Promise<void>((resolve) => io.close(() => resolve()));
      wss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

function waitForSocketEvent<T>(client: ClientSocket, event: string, timeoutMs = 750): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(event);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function waitForWebSocketClose(ws: WebSocket, timeoutMs = 750): Promise<number> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(-1), timeoutMs);
    ws.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    ws.on("error", () => {});
  });
}

describe("private access WebSocket enforcement", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  it("rejects Socket.io handshakes without an access cookie", async () => {
    const server = await createServer();
    cleanup = server.cleanup;

    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: "abc-xyz" },
    });
    clients.push(client);

    const error = await new Promise<Error>((resolve) => {
      client.on("connect_error", (err) => resolve(err));
    });

    expect(error.message).toContain("Access required");
    expect(error).toMatchObject({ data: { code: "access_required" } });
    expect(client.active).toBe(false);
  });

  it("distinguishes a failing access store at handshake from a revoked session", async () => {
    const server = await createServer();
    cleanup = server.cleanup;
    vi.spyOn(server.accessService, "validateCookie").mockRejectedValue(new Error("offline"));
    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: "abc-xyz" },
    });
    clients.push(client);
    await expect(waitForSocketEvent(client, "connect_error")).resolves.toMatchObject({
      data: { code: "unavailable" },
    });
    expect(client.active).toBe(false);
  });

  it("refuses events but keeps a seated socket through access store outages", async () => {
    const server = await createServer({ accessRevalidationIntervalMs: 25 });
    cleanup = server.cleanup;
    const { roomCode } = await server.roomStore.create("collaboration");
    const login = await server.accessService.login("demo-code", new Date());
    if (!login.allowed) throw new Error("login failed");
    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode },
      extraHeaders: { cookie: login.cookieHeader },
    });
    clients.push(client);
    await waitForSocketEvent(client, "connect");
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await waitForSocketEvent(client, SocketEvents.USER_JOINED);
    const expired = vi.fn(),
      rejected = vi.fn();
    client.on(SocketEvents.ACCESS_REQUIRED, expired);
    client.on(SocketEvents.EVENT_REJECTED, rejected);
    const check = vi
      .spyOn(server.accessService, "validateCookie")
      .mockRejectedValue(new Error("offline"));
    await vi.waitFor(() => expect(check.mock.calls.length).toBeGreaterThan(1));
    expect(expired).not.toHaveBeenCalled();
    expect(client.connected).toBe(true);
    for (const event of [SocketEvents.USER_JOIN, SocketEvents.CODE_RUN]) {
      client.emit(event);
      await expect(waitForSocketEvent(client, SocketEvents.EVENT_REJECTED)).resolves.toEqual({
        event,
        reason: "The room is unavailable right now. Try again shortly.",
        ...(event === SocketEvents.USER_JOIN ? { code: "join_unavailable" } : {}),
      });
    }
    await expect(client.timeout(750).emitWithAck(SocketEvents.ROOM_LEAVE)).resolves.toEqual({
      ok: false,
    });
    check.mockRestore();
    await expect(client.timeout(750).emitWithAck(SocketEvents.ROOM_LEAVE)).resolves.toEqual({
      ok: true,
    });
    vi.spyOn(server.accessService, "validateCookie").mockRejectedValue(new Error("offline"));
    client.emit(SocketEvents.CODE_RUN);
    await expect(client.timeout(750).emitWithAck(SocketEvents.ROOM_LEAVE)).resolves.toEqual({
      ok: false,
    });
    expect(expired).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledTimes(2);
    expect(client.connected).toBe(true);
  });

  it("allows Socket.io handshakes with a valid access cookie", async () => {
    const server = await createServer();
    cleanup = server.cleanup;
    const login = await server.accessService.login("demo-code", new Date());
    if (!login.allowed) throw new Error("Unable to create access cookie");

    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: "abc-xyz" },
      extraHeaders: { cookie: login.cookieHeader },
    });
    clients.push(client);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("connect timeout")), 3000);
      client.on("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      client.on("connect_error", reject);
    });

    expect(client.connected).toBe(true);
  });

  it("rejects room joins after a previously valid access session is revoked", async () => {
    const server = await createServer();
    cleanup = server.cleanup;
    const room = await server.roomStore.create("collaboration");
    const login = await server.accessService.login("demo-code", new Date());
    if (!login.allowed) throw new Error("Unable to create access cookie");
    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: room.roomCode },
      extraHeaders: { cookie: login.cookieHeader },
    });
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      client.on("connect", resolve);
      client.on("connect_error", reject);
    });

    server.store.revokeFirstSession();
    const accessRequired = waitForSocketEvent<{ reason: string }>(client, "access:required");
    const disconnected = waitForSocketEvent(client, "disconnect");
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    await expect(accessRequired).resolves.toEqual({ reason: "session_revoked" });
    await expect(disconnected).resolves.toBeDefined();
  });

  it("disconnects idle Socket.io clients after access is revoked", async () => {
    const server = await createServer({ accessRevalidationIntervalMs: 25 });
    cleanup = server.cleanup;
    const login = await server.accessService.login("demo-code", new Date());
    if (!login.allowed) throw new Error("Unable to create access cookie");
    const client = ioClient(`http://${TEST_HOST}:${server.port}`, {
      path: "/ws/socket",
      transports: ["websocket"],
      query: { roomCode: "abc-xyz" },
      extraHeaders: { cookie: login.cookieHeader },
    });
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      client.on("connect", resolve);
      client.on("connect_error", reject);
    });

    server.store.revokeFirstSession();

    await expect(waitForSocketEvent(client, "disconnect", 1_000)).resolves.toBeDefined();
  });

  it("rejects Yjs upgrades without an access cookie", async () => {
    const server = await createServer();
    cleanup = server.cleanup;
    const room = await server.roomStore.create("collaboration");

    const ws = new WebSocket(
      `ws://${TEST_HOST}:${server.port}/ws/yjs/${room.roomCode}?token=${room.yjsToken}`,
    );

    const outcome = await new Promise<number | "open">((resolve) => {
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve("open"));
      ws.on("error", () => {});
    });
    ws.terminate();

    expect(outcome).toBe(403);
    expect(server.roomReads).not.toHaveBeenCalled();
  });

  it("disconnects active Yjs clients after access is revoked", async () => {
    const server = await createServer({ accessRevalidationIntervalMs: 25 });
    cleanup = server.cleanup;
    const room = await server.roomStore.create("collaboration");
    const login = await server.accessService.login("demo-code", new Date());
    if (!login.allowed) throw new Error("Unable to create access cookie");
    const ws = new WebSocket(
      `ws://${TEST_HOST}:${server.port}/ws/yjs/${room.roomCode}?token=${room.yjsToken}`,
      { headers: { cookie: login.cookieHeader } },
    );
    await new Promise<void>((resolve, reject) => {
      ws.on("open", resolve);
      ws.on("error", reject);
    });

    server.store.revokeFirstSession();

    await expect(waitForWebSocketClose(ws, 1_000)).resolves.toBe(4401);
  });
});

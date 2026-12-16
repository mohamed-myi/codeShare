import http from "node:http";
import type {
  RoomMode,
  RoomState,
  UserJoinedPayload,
  YjsTokenRotatedPayload,
} from "@codeshare/shared";
import { roomLeaveAckSchema, SocketEvents, userDepartedPayloadSchema } from "@codeshare/shared";
import Fastify from "fastify";
import { Server as SocketIOServer } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { sweepIdleRooms } from "../../lib/idleRoomSweep.js";
import { createLogger } from "../../lib/logger.js";
import { RoomTimers } from "../../lib/roomTimers.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { roomRoutes } from "../../routes/rooms.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { registerUpgradeHandler } from "../../ws/upgrade.js";
import { setupYjsServer } from "../../ws/yjs.js";
import { createTestConfig } from "../helpers/configHelper.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { listenOnLocalhost, TEST_HOST } from "../helpers/networkTestHelper.js";
import { nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-H2a, AC-H2b, AC-H2c, AC-H2e, AC-H2f, AC-H2g, AC-XA6, AC-M13d, R-14:
// Leave room removes the user at once. Only a disconnect without Leave holds a seat.

const logger = createLogger("silent");
const GRACE_MS = 10_000;
const ROOM_IDLE_TTL_MS = 30 * 60_000;
const ACK_TIMEOUT_MS = 2_000;

const STORES: Array<[string, () => ManagedRoomStore]> = [
  ["memory store", () => new MemoryRoomStore({ roomOptions: { gracePeriodMs: GRACE_MS } })],
  [
    "purity-wrapped memory store",
    () => wrapStoreForPurity(new MemoryRoomStore({ roomOptions: { gracePeriodMs: GRACE_MS } })),
  ],
];

describe.each(STORES)("Leave room frees the seat: %s", (_name, makeStore) => {
  let store: ManagedRoomStore;
  let timers: RoomTimers;
  let deadlines: MemoryDeadlineScheduler | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let port = 0;
  const clients: ClientSocket[] = [];
  const sockets: WebSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    store = makeStore();
    timers = new RoomTimers();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    for (const ws of sockets) ws.terminate();
    sockets.length = 0;
    timers.clearAll();
    await cleanup?.();
    cleanup = undefined;
    await deadlines?.stop();
    deadlines = undefined;
    vi.useRealTimers();
  });

  /** Socket.io and the Yjs upgrade on 1 HTTP server, as in production. */
  async function setup(mode: RoomMode = "collaboration"): Promise<string> {
    const { roomCode } = await store.create(mode);
    const httpServer = http.createServer();
    const io = new SocketIOServer({
      path: "/ws/socket",
      cors: { origin: "*" },
      serveClient: false,
      transports: ["websocket"],
      pingInterval: 60_000,
      pingTimeout: 60_000,
    });
    io.attach(httpServer, { path: "/ws/socket" });
    // Built after the fake timers, so its clock is the fake one.
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(io, logger, { roomStore: store, roomTimers: timers, deadlines });
    const { wss } = setupYjsServer(logger, { onRoomDestroy: () => () => {} });
    httpServer.removeAllListeners("upgrade");
    registerUpgradeHandler(httpServer, { yjsWss: wss, io, logger, roomStore: store });
    port = await listenOnLocalhost(httpServer);
    cleanup = async () => {
      io.disconnectSockets(true);
      await new Promise<void>((resolve) => io.close(() => resolve()));
      wss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    };
    return roomCode;
  }

  async function connect(roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  async function join(
    client: ClientSocket,
    displayName: string,
    reconnectToken?: string,
  ): Promise<UserJoinedPayload> {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const joined = await result;
    if (joined.kind !== "joined") throw new Error(`join failed: ${joined.kind}`);
    return joined.payload;
  }

  async function pair(mode: RoomMode = "collaboration") {
    const roomCode = await setup(mode);
    const alex = await connect(roomCode);
    const blair = await connect(roomCode);
    const alexJoined = await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    const blairJoined = await join(blair, "Blair");
    await peerJoined;
    return { roomCode, alex, blair, alexJoined, blairJoined };
  }

  async function leave(client: ClientSocket): Promise<unknown> {
    return client.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
  }

  async function roomInfo(roomCode: string): Promise<Record<string, unknown>> {
    const app = Fastify();
    const config = createTestConfig();
    await registerRateLimit(app, { config });
    app.register(roomRoutes, { prefix: "/api", config, roomStore: store });
    await app.ready();
    try {
      const res = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });
      expect(res.statusCode).toBe(200);
      return res.json() as Record<string, unknown>;
    } finally {
      await app.close();
    }
  }

  /** The HTTP status the server answers a Yjs upgrade with, or "open" if a WebSocket opened. */
  function upgradeOutcome(roomCode: string, token: string): Promise<number | "open"> {
    const ws = new WebSocket(`ws://${TEST_HOST}:${port}/ws/yjs/${roomCode}?token=${token}`);
    sockets.push(ws);
    return new Promise((resolve) => {
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve("open"));
      ws.on("error", () => {});
    });
  }

  async function storedNames(roomCode: string): Promise<string[] | undefined> {
    return (await store.get(roomCode))?.users.map((user) => user.displayName);
  }

  describe("the seat is free once the leave is acked (AC-H2a, R-14)", () => {
    it("lowers the room info user count by 1 at the ack", async () => {
      const { roomCode, blair } = await pair();
      expect(await roomInfo(roomCode)).toMatchObject({ exists: true, userCount: 2, maxUsers: 2 });

      expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: true });

      expect(await roomInfo(roomCode)).toMatchObject({ exists: true, userCount: 1, maxUsers: 2 });
    });

    it("removes the leaver from the stored room at the ack, while their socket is still open", async () => {
      const { roomCode, blair, blairJoined } = await pair();

      await leave(blair);

      expect(blair.connected).toBe(true);
      const room = await store.get(roomCode);
      expect(room?.users.some((user) => user.id === blairJoined.userId)).toBe(false);
      expect(room?.users.map((user) => user.displayName)).toEqual(["Alex"]);
    });
  });

  describe("someone can join right after a leave (AC-H2b)", () => {
    it("lets a new person join the freed seat at once", async () => {
      const { roomCode, blair } = await pair();
      await leave(blair);

      const casey = await connect(roomCode);
      const result = await (async () => {
        const pending = nextJoinResult(casey);
        casey.emit(SocketEvents.USER_JOIN, { displayName: "Casey" });
        return pending;
      })();

      expect(result.kind).toBe("joined");
      expect(await storedNames(roomCode)).toEqual(["Alex", "Casey"]);
    });

    it("lets the leaver join again from another tab as a new user", async () => {
      const { roomCode, blair, blairJoined } = await pair();
      await leave(blair);

      const otherTab = await connect(roomCode);
      const again = await join(otherTab, "Blair");

      expect(again.userId).not.toBe(blairJoined.userId);
      expect(again.reconnectToken).not.toBe(blairJoined.reconnectToken);
      expect(await storedNames(roomCode)).toEqual(["Alex", "Blair"]);
    });

    it("seats the leaver as a new user even with the reconnect token from before the leave", async () => {
      const { roomCode, blair, blairJoined } = await pair();
      await leave(blair);
      blair.disconnect();

      const otherTab = await connect(roomCode);
      const again = await join(otherTab, "Blair", blairJoined.reconnectToken);

      expect(again.userId).not.toBe(blairJoined.userId);
      expect((await store.get(roomCode))?.users).toHaveLength(2);
    });
  });

  describe("the person who stays (AC-H2c)", () => {
    it("gets 1 departure notice and a new Yjs token, and the old token no longer opens the editor", async () => {
      const { roomCode, alex, blair, alexJoined, blairJoined } = await pair();
      const departures: unknown[] = [];
      alex.on(SocketEvents.USER_DEPARTED, (payload: unknown) => departures.push(payload));
      const rotated = waitForEvent<YjsTokenRotatedPayload>(alex, SocketEvents.YJS_TOKEN_ROTATED);
      const oldToken = alexJoined.yjsToken;
      expect(await upgradeOutcome(roomCode, oldToken)).toBe("open");

      await leave(blair);
      const { yjsToken: newToken } = await rotated;
      blair.disconnect();
      await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

      expect(departures).toHaveLength(1);
      expect(userDepartedPayloadSchema.parse(departures[0])).toMatchObject({
        userId: blairJoined.userId,
        displayName: "Blair",
      });
      expect(newToken).not.toBe(oldToken);
      expect((await store.get(roomCode))?.yjsToken).toBe(newToken);
      expect(await upgradeOutcome(roomCode, oldToken)).toBe(401);
      expect(await upgradeOutcome(roomCode, newToken)).toBe("open");
    });

    it("sends the new Yjs token to the stayer only, not to the leaver", async () => {
      const { alex, blair } = await pair();
      const leaverRotations: unknown[] = [];
      blair.on(SocketEvents.YJS_TOKEN_ROTATED, (payload: unknown) => leaverRotations.push(payload));
      const rotated = waitForEvent(alex, SocketEvents.YJS_TOKEN_ROTATED);

      await leave(blair);
      await rotated;

      expect(leaverRotations).toEqual([]);
    });
  });

  describe("a disconnect without Leave room (AC-H2e)", () => {
    it("holds the seat for the full grace period, and the same tab takes it back with its token", async () => {
      const { roomCode, blair, blairJoined } = await pair();

      blair.disconnect();
      await vi.waitFor(async () => {
        const user = (await store.get(roomCode))?.users.find((u) => u.id === blairJoined.userId);
        expect(user?.connected).toBe(false);
      });
      await vi.advanceTimersByTimeAsync(GRACE_MS - 1_000);

      expect(await roomInfo(roomCode)).toMatchObject({ userCount: 2 });
      const stranger = await connect(roomCode);
      const strangerResult = nextJoinResult(stranger);
      stranger.emit(SocketEvents.USER_JOIN, { displayName: "Casey" });
      expect((await strangerResult).kind).toBe("full");

      const sameTab = await connect(roomCode);
      const back = await join(sameTab, "Blair", blairJoined.reconnectToken);
      expect(back.userId).toBe(blairJoined.userId);
    });
  });

  describe("the last person leaves (AC-H2f)", () => {
    it("keeps the room open and empty, and anyone with the link can join", async () => {
      const roomCode = await setup();
      const alex = await connect(roomCode);
      await join(alex, "Alex");

      expect(roomLeaveAckSchema.parse(await leave(alex))).toEqual({ ok: true });

      expect(await roomInfo(roomCode)).toMatchObject({ exists: true, userCount: 0 });
      const casey = await connect(roomCode);
      await join(casey, "Casey");
      expect(await storedNames(roomCode)).toEqual(["Casey"]);
    });

    it("lets the idle sweep remove the empty room no earlier than the idle time after the leave", async () => {
      const roomCode = await setup();
      const alex = await connect(roomCode);
      await join(alex, "Alex");
      // The last activity before the leave was long ago.
      await store.update(roomCode, (room) => {
        room.lastActivityAt = new Date(Date.now() - 20 * 60_000);
      });

      await leave(alex);
      const leftAtMs = Date.now();
      const sweep = (nowMs: number) =>
        sweepIdleRooms({ store, idleRoomTtlMs: ROOM_IDLE_TTL_MS, logger }, nowMs);

      expect(await sweep(leftAtMs + ROOM_IDLE_TTL_MS - 1_000)).toBe(0);
      expect(await store.get(roomCode)).toBeDefined();
      expect(await roomInfo(roomCode)).toMatchObject({ exists: true, userCount: 0 });

      alex.disconnect();
      expect(await sweep(leftAtMs + ROOM_IDLE_TTL_MS + 1_000)).toBe(1);
      expect(await store.get(roomCode)).toBeUndefined();
    });

    it("keeps the room when the leaver's socket closes after the leave, past the grace period", async () => {
      const roomCode = await setup();
      const alex = await connect(roomCode);
      await join(alex, "Alex");

      await leave(alex);
      alex.disconnect();
      await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

      expect(await roomInfo(roomCode)).toMatchObject({ exists: true, userCount: 0 });
    });
  });

  describe("a room an older release stored with a user marked as left (AC-H2g)", () => {
    it("frees that seat when the grace period ends, with no second departure notice", async () => {
      const { roomCode, alex, blair, blairJoined } = await pair();
      const departures: unknown[] = [];
      alex.on(SocketEvents.USER_DEPARTED, (payload: unknown) => departures.push(payload));
      // An older release recorded the leave by marking the user, and kept the seat.
      await store.update(roomCode, (room) => {
        const user = room.users.find((u) => u.id === blairJoined.userId);
        if (user) user.hasLeft = true;
      });

      blair.disconnect();
      await vi.waitFor(async () => {
        const user = (await store.get(roomCode))?.users.find((u) => u.id === blairJoined.userId);
        expect(user?.connected).toBe(false);
      });
      await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

      await vi.waitFor(async () => expect(await storedNames(roomCode)).toEqual(["Alex"]));
      expect(departures).toEqual([]);
      expect(await roomInfo(roomCode)).toMatchObject({ userCount: 1 });
    });
  });

  describe("a host alone leaves and opens the invite link again (AC-XA6)", () => {
    it("lists the host once, and a partner can still join", async () => {
      const roomCode = await setup();
      const firstTab = await connect(roomCode);
      const first = await join(firstTab, "Alex");

      await leave(firstTab);
      const newTab = await connect(roomCode);
      const sync = waitForEvent<RoomState>(newTab, SocketEvents.ROOM_SYNC);
      const again = await join(newTab, "Alex");
      const state = await sync;

      expect(again.userId).not.toBe(first.userId);
      expect(state.users.map((user) => user.displayName)).toEqual(["Alex"]);
      expect(state.users.filter((user) => user.connected === false)).toEqual([]);
      const partner = await connect(roomCode);
      const partnerResult = nextJoinResult(partner);
      partner.emit(SocketEvents.USER_JOIN, { displayName: "Blair" });
      expect((await partnerResult).kind).toBe("joined");
    });
  });

  describe("a reload by the person who stays (AC-M13d)", () => {
    it("doesn't list the person who left", async () => {
      const { roomCode, alex, blair, alexJoined } = await pair();
      const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);
      await leave(blair);
      await departed;

      alex.disconnect();
      const reloaded = await connect(roomCode);
      const sync = waitForEvent<RoomState>(reloaded, SocketEvents.ROOM_SYNC);
      const back = await join(reloaded, "Alex", alexJoined.reconnectToken);
      const state = await sync;

      expect(back.userId).toBe(alexJoined.userId);
      expect(state.users.map((user) => user.displayName)).toEqual(["Alex"]);
    });
  });

  describe("interview rooms", () => {
    it("gives the interviewer role to the next new user after the interviewer leaves", async () => {
      const { roomCode, alex, alexJoined } = await pair("interview");
      expect(alexJoined.role).toBe("interviewer");

      await leave(alex);
      const casey = await connect(roomCode);
      const caseyJoined = await join(casey, "Casey");

      expect(caseyJoined.role).toBe("interviewer");
    });
  });
});

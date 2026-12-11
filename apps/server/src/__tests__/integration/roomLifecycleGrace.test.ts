import type { UserJoinedPayload, YjsTokenRotatedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { roomManager } from "../../models/RoomManager.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import {
  countEvents,
  LIFECYCLE_STORE_VARIANTS,
  nextJoinResult,
} from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");
const GRACE_MS = 10_000;

describe.each(LIFECYCLE_STORE_VARIANTS)("room lifecycle grace period: $name", ({ make }) => {
  let store: RoomStore;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    roomManager.configureDefaults({ gracePeriodMs: GRACE_MS });
    store = make();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    roomManager.resetRooms();
    roomManager.resetDefaults();
    await cleanup?.();
    cleanup = undefined;
    vi.useRealTimers();
  });

  async function setup(ipRateLimiter?: RateLimitConsumer) {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    const serverDisconnects: string[] = [];
    server.io.on("connection", (socket) => {
      socket.on("disconnect", () => serverDisconnects.push(socket.id));
    });
    setupSocketIO(server.io, logger, { roomStore: store, ipRateLimiter });
    return { roomCode, port: server.port, serverDisconnects };
  }

  async function connect(port: number, roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  async function join(client: ClientSocket, displayName: string, reconnectToken?: string) {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    return result;
  }

  async function joinedPayload(client: ClientSocket, displayName: string) {
    const result = await join(client, displayName);
    if (result.kind !== "joined") throw new Error(`join failed: ${result.kind}`);
    return result.payload;
  }

  async function disconnectAndWait(roomCode: string, client: ClientSocket, userId: string) {
    client.disconnect();
    await vi.waitFor(async () => {
      const user = (await store.get(roomCode))?.users.find((candidate) => candidate.id === userId);
      expect(user?.connected).toBe(false);
    });
  }

  function graceTimerCount(roomCode: string): number {
    return roomManager.getRoom(roomCode)?.gracePeriodTimers.size ?? 0;
  }

  it("sends user:left once and removes the user with 1 Yjs token rotation after the grace period", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const bob = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await joinedPayload(bob, "Bob");
    const leftCount = countEvents(bob, SocketEvents.USER_LEFT);
    const rotations: string[] = [];
    bob.on(SocketEvents.YJS_TOKEN_ROTATED, (payload: YjsTokenRotatedPayload) =>
      rotations.push(payload.yjsToken),
    );

    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    expect(graceTimerCount(roomCode)).toBe(1);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(() => expect(rotations).toHaveLength(1));
    const room = await store.get(roomCode);
    expect(leftCount()).toBe(1);
    expect(room?.users.map((user) => user.displayName)).toEqual(["Bob"]);
    expect(room?.yjsToken).toBe(rotations[0]);
    expect(room?.yjsToken).not.toBe(aliceJoined.yjsToken);
    expect(graceTimerCount(roomCode)).toBe(0);
  });

  it("destroys the room when the last user's grace period ends", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");

    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });

  it("keeps a user who reconnects before the grace period ends and clears their timer", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);

    const returning = await connect(port, roomCode);
    const result = await join(returning, "Alice", aliceJoined.reconnectToken);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    expect(result.kind === "joined" && result.payload.userId).toBe(aliceJoined.userId);
    expect(graceTimerCount(roomCode)).toBe(0);
    const user = (await store.get(roomCode))?.users[0];
    expect(user?.connected).toBe(true);
    expect(user?.socketId).toBe(returning.id);
  });

  it("reports room not found to a reconnect that arrives after the grace period ended", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());

    const returning = await connect(port, roomCode);
    const result = await join(returning, "Alice", aliceJoined.reconnectToken);

    expect(result).toEqual({ kind: "rejected", reason: "Room not found." });
  });

  it("restores the user or reports room not found when a reconnect races the grace expiry", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    const returning = await connect(port, roomCode);
    await vi.advanceTimersByTimeAsync(GRACE_MS - 5);

    const resultPromise = join(returning, "Alice", aliceJoined.reconnectToken);
    await vi.advanceTimersByTimeAsync(10);
    const result = await resultPromise;
    await vi.advanceTimersByTimeAsync(GRACE_MS);

    const room = await store.get(roomCode);
    if (result.kind === "joined") {
      expect(result.payload.userId).toBe(aliceJoined.userId);
      expect(room?.users.find((user) => user.id === aliceJoined.userId)?.connected).toBe(true);
      expect(graceTimerCount(roomCode)).toBe(0);
    } else {
      expect(result).toEqual({ kind: "rejected", reason: "Room not found." });
      expect(room).toBeUndefined();
    }
  });

  // Holds join attempts at the rate limiter while armed, so a test can drop the socket mid-join.
  function gatedJoinLimiter() {
    const gate = { armed: true, started: false, release: () => {} };
    const limiter: RateLimitConsumer = {
      consume: async (bucket) => {
        if (bucket === "join-attempt" && gate.armed) {
          gate.started = true;
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
        return { allowed: true, retryAfterSeconds: 0 };
      },
    };
    return { gate, limiter };
  }

  async function dropDuringJoin(options: {
    client: ClientSocket;
    gate: ReturnType<typeof gatedJoinLimiter>["gate"];
    serverDisconnects: string[];
    reconnectToken?: string;
  }) {
    const socketId = options.client.id;
    options.client.emit(SocketEvents.USER_JOIN, {
      displayName: "Alice",
      reconnectToken: options.reconnectToken,
    });
    await vi.waitFor(() => expect(options.gate.started).toBe(true));
    options.client.disconnect();
    await vi.waitFor(() => expect(options.serverDisconnects).toContain(socketId));
    options.gate.release();
  }

  async function expectReleasedAndExpiring(roomCode: string) {
    await vi.waitFor(async () => {
      const user = (await store.get(roomCode))?.users[0];
      expect(user?.connected).toBe(false);
      expect(user?.socketId).toBeNull();
    });
    expect(graceTimerCount(roomCode)).toBe(1);

    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  }

  it("marks a new user disconnected when the socket drops while its join is in flight", async () => {
    const { gate, limiter } = gatedJoinLimiter();
    const { roomCode, port, serverDisconnects } = await setup(limiter);
    const alice = await connect(port, roomCode);

    await dropDuringJoin({ client: alice, gate, serverDisconnects });

    await expectReleasedAndExpiring(roomCode);
  });

  it("keeps the grace timer when the socket drops while its reconnect is in flight", async () => {
    const { gate, limiter } = gatedJoinLimiter();
    gate.armed = false;
    const { roomCode, port, serverDisconnects } = await setup(limiter);
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    gate.armed = true;
    const returning = await connect(port, roomCode);

    await dropDuringJoin({
      client: returning,
      gate,
      serverDisconnects,
      reconnectToken: aliceJoined.reconnectToken,
    });

    await expectReleasedAndExpiring(roomCode);
  });
});

describe("room lifecycle user payloads", () => {
  it("never sends a reconnect or Yjs token to the other user", async () => {
    const { roomCode } = await LIFECYCLE_STORE_VARIANTS[0].make().create("collaboration");
    const server = await createTestServer();
    setupSocketIO(server.io, logger, { roomStore: LIFECYCLE_STORE_VARIANTS[0].make() });
    const alice = createTestClient(server.port, roomCode);
    const bob = createTestClient(server.port, roomCode);
    try {
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);
      const aliceJoined = waitForEvent<UserJoinedPayload>(alice, SocketEvents.USER_JOINED);
      alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
      await aliceJoined;

      const broadcast = waitForEvent<UserJoinedPayload>(alice, SocketEvents.USER_JOINED);
      const bobJoined = waitForEvent<UserJoinedPayload>(bob, SocketEvents.USER_JOINED);
      bob.emit(SocketEvents.USER_JOIN, { displayName: "Bob" });
      const [presence, own] = await Promise.all([broadcast, bobJoined]);

      expect(own.reconnectToken).not.toBe("");
      expect(presence).toMatchObject({ userId: own.userId, reconnectToken: "", yjsToken: "" });
    } finally {
      alice.disconnect();
      bob.disconnect();
      roomManager.resetRooms();
      await server.cleanup();
    }
  });
});

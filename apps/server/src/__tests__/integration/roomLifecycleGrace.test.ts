import type {
  RoomMode,
  RoomState,
  UserJoinedPayload,
  YjsTokenRotatedPayload,
} from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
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
  let serverIo: Server | undefined;
  let deadlines: MemoryDeadlineScheduler | undefined;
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
    await deadlines?.stop();
    deadlines = undefined;
    vi.useRealTimers();
  });

  async function setup(mode: RoomMode = "collaboration") {
    const { roomCode } = await store.create(mode);
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    serverIo = server.io;
    // Built after the fake timers, so its clock is the fake one.
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(server.io, logger, { roomStore: store, deadlines });
    return { roomCode, port: server.port };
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

  function graceTimerCount(): number {
    return deadlines?.pendingCount() ?? 0;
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
    expect(graceTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(() => expect(rotations).toHaveLength(1));
    const room = await store.get(roomCode);
    expect(leftCount()).toBe(1);
    expect(room?.users.map((user) => user.displayName)).toEqual(["Bob"]);
    expect(room?.yjsToken).toBe(rotations[0]);
    expect(room?.yjsToken).not.toBe(aliceJoined.yjsToken);
    expect(graceTimerCount()).toBe(0);
  });

  it("gives the interviewer role to the next joiner after the interviewer's grace period ends", async () => {
    const { roomCode, port } = await setup("interview");
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    expect(aliceJoined.role).toBe("interviewer");
    expect((await joinedPayload(await connect(port, roomCode), "Bob")).role).toBe("candidate");

    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(async () => expect((await store.get(roomCode))?.users).toHaveLength(1));

    expect((await joinedPayload(await connect(port, roomCode), "Carol")).role).toBe("interviewer");
  });

  it("destroys the room when the last user's grace period ends", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");

    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });

  it("takes back the seat with the token a lost reconnect reply replaced, while the room is full", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await joinedPayload(await connect(port, roomCode), "Bob");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    // The client never sees this reply, so it keeps its first token.
    const lostReply = await connect(port, roomCode);
    const rotated = await join(lostReply, "Alice", aliceJoined.reconnectToken);
    expect(rotated.kind).toBe("joined");
    await disconnectAndWait(roomCode, lostReply, aliceJoined.userId);

    const back = await join(await connect(port, roomCode), "Alice", aliceJoined.reconnectToken);

    expect(back).toMatchObject({ kind: "joined", payload: { userId: aliceJoined.userId } });
    expect((await store.get(roomCode))?.users).toHaveLength(2);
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
    expect(graceTimerCount()).toBe(0);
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
      expect(graceTimerCount()).toBe(0);
    } else {
      expect(result).toEqual({ kind: "rejected", reason: "Room not found." });
      expect(room).toBeUndefined();
    }
  });

  it("waits out the rest of the grace period when the user disconnected again after the timer started", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.advanceTimersByTimeAsync(4_000);
    // As if the user came back and left again on another instance, without this timer knowing.
    const disconnectedAt = Date.now();
    await store.update(roomCode, (room) => {
      room.users[0].disconnectedAt = disconnectedAt;
    });

    await vi.advanceTimersByTimeAsync(GRACE_MS - 4_000 + 50);
    expect((await store.get(roomCode))?.users).toHaveLength(1);
    expect(graceTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(4_000);
    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });

  it("sends the rotated Yjs token only to seated users", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const bob = await connect(port, roomCode);
    const waiting = await connect(port, roomCode);
    const aliceJoined = await joinedPayload(alice, "Alice");
    await joinedPayload(bob, "Bob");
    // A socket in the Socket.io room whose join hasn't committed yet.
    if (!serverIo || !waiting.id) throw new Error("server or socket id missing");
    serverIo.in(waiting.id).socketsJoin(roomCode);
    const bobRotations = countEvents(bob, SocketEvents.YJS_TOKEN_ROTATED);
    const waitingRotations = countEvents(waiting, SocketEvents.YJS_TOKEN_ROTATED);
    const waitingLeft = countEvents(waiting, SocketEvents.USER_LEFT);

    await disconnectAndWait(roomCode, alice, aliceJoined.userId);
    await vi.waitFor(() => expect(waitingLeft()).toBe(1));
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(() => expect(bobRotations()).toBe(1));
    expect(waitingRotations()).toBe(0);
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

  it("keeps internal user fields and replaced tokens out of room:sync", async () => {
    const store = LIFECYCLE_STORE_VARIANTS[0].make();
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer();
    setupSocketIO(server.io, logger, { roomStore: store });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      await waitForEvent(client, "connect");
      return client;
    };
    const clients: ClientSocket[] = [];
    try {
      const alice = await connect();
      clients.push(alice);
      const first = nextJoinResult(alice);
      alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
      const aliceJoined = await first;
      if (aliceJoined.kind !== "joined") throw new Error(aliceJoined.kind);
      alice.disconnect();
      await vi.waitFor(async () =>
        expect((await store.get(roomCode))?.users[0].connected).toBe(false),
      );
      const back = await connect();
      clients.push(back);
      const second = nextJoinResult(back);
      back.emit(SocketEvents.USER_JOIN, {
        displayName: "Alice",
        reconnectToken: aliceJoined.payload.reconnectToken,
      });
      await second;

      const bob = await connect();
      clients.push(bob);
      const sync = waitForEvent<RoomState>(bob, SocketEvents.ROOM_SYNC);
      bob.emit(SocketEvents.USER_JOIN, { displayName: "Bob" });
      const state = await sync;

      for (const user of state.users) {
        expect(Object.keys(user).sort()).toEqual(["connected", "displayName", "id", "role"]);
      }
      expect(JSON.stringify(state)).not.toContain(aliceJoined.payload.reconnectToken);
    } finally {
      for (const client of clients) client.disconnect();
      roomManager.resetRooms();
      await server.cleanup();
    }
  });
});

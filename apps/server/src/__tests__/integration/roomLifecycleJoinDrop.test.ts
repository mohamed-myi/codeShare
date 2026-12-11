import type { RoomMode } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { RoomTimers } from "../../lib/roomTimers.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { LIFECYCLE_STORE_VARIANTS, nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");
const GRACE_MS = 10_000;

// Holds join attempts at the rate limiter while armed, so a test can drop the socket mid-join.
function gatedJoinLimiter() {
  const gate = { armed: true, started: false, release: () => {} };
  const limiter: RateLimitConsumer = {
    consume: async (bucket) => {
      if (bucket === "join-attempt" && gate.armed) {
        gate.started = true;
        await new Promise<void>((resolve) => {
          gate.release = () => {
            gate.armed = false;
            resolve();
          };
        });
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
  return { gate, limiter };
}

type Gate = ReturnType<typeof gatedJoinLimiter>["gate"];

/** Rejects the first update after a join seats a new user, which is the undo of a dropped join. */
function failingFirstUndo(inner: RoomStore) {
  const state = { armed: false, rejected: 0 };
  const store: RoomStore = {
    create: (mode) => inner.create(mode),
    get: (code) => inner.get(code),
    destroyIf: (code, check) => inner.destroyIf(code, check),
    destroy: (code) => inner.destroy(code),
    count: () => inner.count(),
    update: async (code, mutate) => {
      if (state.armed) {
        state.armed = false;
        state.rejected += 1;
        throw new Error("room store unavailable");
      }
      const result = await inner.update(code, mutate);
      const isJoin = typeof result === "object" && result !== null && "kind" in result;
      if (isJoin && result.kind === "joined" && state.rejected === 0) state.armed = true;
      return result;
    },
  };
  return { store, rejected: () => state.rejected };
}

describe.each(LIFECYCLE_STORE_VARIANTS)("room lifecycle join dropped mid-join: $name", ({
  make,
}) => {
  let store: RoomStore;
  let timers: RoomTimers;
  let deadlines: MemoryDeadlineScheduler | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    store = make({ gracePeriodMs: GRACE_MS });
    timers = new RoomTimers();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    timers.clearAll();
    await cleanup?.();
    cleanup = undefined;
    await deadlines?.stop();
    deadlines = undefined;
    vi.useRealTimers();
  });

  async function setup(mode: RoomMode = "collaboration") {
    const { gate, limiter } = gatedJoinLimiter();
    const { roomCode } = await store.create(mode);
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    const serverDisconnects: string[] = [];
    server.io.on("connection", (socket) => {
      socket.on("disconnect", () => serverDisconnects.push(socket.id));
    });
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(server.io, logger, {
      roomStore: store,
      roomTimers: timers,
      ipRateLimiter: limiter,
      deadlines,
    });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    return { roomCode, gate, serverDisconnects, connect };
  }

  async function join(client: ClientSocket, displayName: string, reconnectToken?: string) {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const settled = await result;
    if (settled.kind !== "joined") throw new Error(`join failed: ${settled.kind}`);
    return settled.payload;
  }

  /** Sends a join, closes the socket while the join waits at the rate limiter, then lets it go on. */
  async function dropDuringJoin(options: {
    client: ClientSocket;
    gate: Gate;
    serverDisconnects: string[];
    reconnectToken?: string;
  }) {
    const socketId = options.client.id;
    options.gate.armed = true;
    options.client.emit(SocketEvents.USER_JOIN, {
      displayName: "Alice",
      reconnectToken: options.reconnectToken,
    });
    await vi.waitFor(() => expect(options.gate.started).toBe(true));
    options.client.disconnect();
    await vi.waitFor(() => expect(options.serverDisconnects).toContain(socketId));
    options.gate.release();
  }

  function graceTimerCount(): number {
    return deadlines?.pendingCount() ?? 0;
  }

  it("removes a new user whose socket drops mid-join and keeps the room for the next join", async () => {
    const { roomCode, gate, serverDisconnects, connect } = await setup();
    gate.armed = false;

    await dropDuringJoin({ client: await connect(), gate, serverDisconnects });

    await vi.waitFor(async () => expect((await store.get(roomCode))?.users).toEqual([]));
    expect(graceTimerCount()).toBe(0);
    const retried = await join(await connect(), "Alice");
    expect((await store.get(roomCode))?.users.map((user) => user.id)).toEqual([retried.userId]);
  });

  it("retries a failed undo of a dropped join until the seat is freed", async () => {
    const outage = failingFirstUndo(store);
    store = outage.store;
    const { roomCode, gate, serverDisconnects, connect } = await setup();

    await dropDuringJoin({ client: await connect(), gate, serverDisconnects });
    await vi.waitFor(() => expect(outage.rejected()).toBe(1));
    expect((await store.get(roomCode))?.users).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(async () => expect((await store.get(roomCode))?.users).toEqual([]));
    expect(graceTimerCount()).toBe(0);
  });

  it("leaves no ghost interviewer when the first Mock Interview join drops", async () => {
    const { roomCode, gate, serverDisconnects, connect } = await setup("interview");

    await dropDuringJoin({ client: await connect(), gate, serverDisconnects });
    await vi.waitFor(async () => expect((await store.get(roomCode))?.users).toEqual([]));

    expect((await join(await connect(), "Bob")).role).toBe("interviewer");
  });

  it("disconnects a reconnect that drops mid-join and keeps the token the client still holds", async () => {
    const { roomCode, gate, serverDisconnects, connect } = await setup();
    gate.armed = false;
    const alice = await connect();
    const aliceJoined = await join(alice, "Alice");
    alice.disconnect();
    await vi.waitFor(async () =>
      expect((await store.get(roomCode))?.users[0].connected).toBe(false),
    );

    await dropDuringJoin({
      client: await connect(),
      gate,
      serverDisconnects,
      reconnectToken: aliceJoined.reconnectToken,
    });

    await vi.waitFor(async () => {
      const user = (await store.get(roomCode))?.users[0];
      expect(user?.connected).toBe(false);
      expect(user?.socketId).toBeNull();
      expect(user?.reconnectToken).toBe(aliceJoined.reconnectToken);
    });
    expect(graceTimerCount()).toBe(1);
    const back = await join(await connect(), "Alice", aliceJoined.reconnectToken);
    expect(back.userId).toBe(aliceJoined.userId);
  });

  it("still removes a dropped reconnect after the grace period", async () => {
    const { roomCode, gate, serverDisconnects, connect } = await setup();
    gate.armed = false;
    const alice = await connect();
    const aliceJoined = await join(alice, "Alice");
    alice.disconnect();
    await vi.waitFor(async () =>
      expect((await store.get(roomCode))?.users[0].connected).toBe(false),
    );

    await dropDuringJoin({
      client: await connect(),
      gate,
      serverDisconnects,
      reconnectToken: aliceJoined.reconnectToken,
    });
    await vi.waitFor(async () => {
      expect((await store.get(roomCode))?.users[0].reconnectToken).toBe(aliceJoined.reconnectToken);
    });
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });
});

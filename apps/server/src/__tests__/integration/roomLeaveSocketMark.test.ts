import type { UserJoinedPayload } from "@codeshare/shared";
import { roomLeaveAckSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { createLogger } from "../../lib/logger.js";
import { RoomTimers } from "../../lib/roomTimers.js";
import { SEAT_RELEASED_MESSAGE } from "../../middleware/authMiddleware.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { LIFECYCLE_STORE_VARIANTS, nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-H2d: from the moment the server starts to record a leave, every event from the leaver's
// socket other than room:leave is dropped with no reply, and the transport stays open.
// AC-H2j, R-5: every room:leave gets an ack.

const logger = createLogger("silent");
// Long, so nothing in a test comes from a grace period.
const GRACE_MS = 5 * 60_000;
const ACK_TIMEOUT_MS = 2_000;
const QUIET_MS = 300;

interface Received {
  event: string;
  args: unknown[];
}

describe.each(LIFECYCLE_STORE_VARIANTS)("leave mark and leave ack: $name", ({ make }) => {
  let store: RoomStore;
  let timers: RoomTimers;
  let deadlines: MemoryDeadlineScheduler | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    store = make({ gracePeriodMs: GRACE_MS });
    timers = new RoomTimers();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const client of clients) client.disconnect();
    clients.length = 0;
    timers.clearAll();
    await cleanup?.();
    cleanup = undefined;
    await deadlines?.stop();
    deadlines = undefined;
  });

  async function setup(options: { dropRoomCode?: boolean } = {}) {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(server.io, logger, { roomStore: store, roomTimers: timers, deadlines });
    if (options.dropRoomCode) {
      // Runs after the server's own handshake middleware, so the socket ends up with no room.
      server.io.use((socket, next) => {
        delete socket.data.roomCode;
        next();
      });
    }
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    return { roomCode, connect };
  }

  async function join(client: ClientSocket, displayName: string): Promise<UserJoinedPayload> {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    const joined = await result;
    if (joined.kind !== "joined") throw new Error(`join failed: ${joined.kind}`);
    return joined.payload;
  }

  async function pair() {
    const { roomCode, connect } = await setup();
    const alex = await connect();
    const blair = await connect();
    const alexJoined = await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    const blairJoined = await join(blair, "Blair");
    await peerJoined;
    return { roomCode, connect, alex, blair, alexJoined, blairJoined };
  }

  function leave(client: ClientSocket): Promise<unknown> {
    return client.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
  }

  /** Records every event the client receives from now on, and whether it disconnected. */
  function record(client: ClientSocket) {
    const received: Received[] = [];
    let disconnected = false;
    client.onAny((event: string, ...args: unknown[]) => received.push({ event, args }));
    client.on("disconnect", () => {
      disconnected = true;
    });
    return { received, disconnected: () => disconnected };
  }

  /** Events that each get a reply from the server when the sender is seated. */
  function sendRoomEvents(client: ClientSocket): void {
    client.emit(SocketEvents.TESTCASE_ADD, {});
    client.emit(SocketEvents.HINT_REQUEST);
    client.emit(SocketEvents.CODE_RUN);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Blair" });
  }

  function quiet(ms = QUIET_MS): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Holds the next store update until the returned release is called. */
  function holdNextUpdate(): { held: Promise<void>; release: () => void } {
    let release!: () => void;
    let markHeld!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = new Promise<void>((resolve) => {
      markHeld = resolve;
    });
    const update = store.update.bind(store);
    vi.spyOn(store, "update").mockImplementationOnce(async (code, mutate) => {
      markHeld();
      await gate;
      return update(code, mutate);
    });
    return { held, release };
  }

  describe("events from the leaver's socket (AC-H2d)", () => {
    it("drops every event after the leave with no reply, no reseat and no transport close", async () => {
      const { roomCode, blair } = await pair();
      expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: true });
      const blairSees = record(blair);

      sendRoomEvents(blair);
      await quiet();

      expect(blairSees.received).toEqual([]);
      expect(blairSees.disconnected()).toBe(false);
      expect(blair.connected).toBe(true);
      expect((await store.get(roomCode))?.users.map((user) => user.displayName)).toEqual(["Alex"]);
    });

    it("never sends the leaver the seat-reset text", async () => {
      const { blair } = await pair();
      await leave(blair);
      const blairSees = record(blair);

      sendRoomEvents(blair);
      await quiet();

      expect(JSON.stringify(blairSees.received)).not.toContain(SEAT_RELEASED_MESSAGE);
    });

    it("drops events that arrive while the leave's store update is held", async () => {
      const { roomCode, blair } = await pair();
      const hold = holdNextUpdate();
      const blairSees = record(blair);

      const ack = leave(blair);
      // Settled later; a failed assertion before that mustn't leave it unhandled.
      ack.catch(() => {});
      await hold.held;
      sendRoomEvents(blair);
      await quiet();
      hold.release();

      expect(roomLeaveAckSchema.parse(await ack)).toEqual({ ok: true });
      await quiet();
      expect(blairSees.received).toEqual([]);
      expect(blair.connected).toBe(true);
      expect((await store.get(roomCode))?.users.map((user) => user.displayName)).toEqual(["Alex"]);
    });

    it("keeps the mark when another simultaneous leave fails", async () => {
      const { blair } = await pair();
      const hold = holdNextUpdate();
      const first = leave(blair);
      await hold.held;
      vi.spyOn(store, "update").mockRejectedValueOnce(new Error("unavailable"));
      expect(await leave(blair)).toEqual({ ok: false });
      const seen = record(blair);
      blair.emit(SocketEvents.TESTCASE_ADD, {});
      await quiet();
      hold.release();
      expect(await first).toEqual({ ok: true });
      expect(seen.received).toEqual([]);
    });
    it("drops errors from a room read overtaken by a leave", async () => {
      const { blair } = await pair();
      let rejectRead: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        vi.spyOn(store, "get").mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectRead = () => reject(new Error("offline"));
              resolve();
            }),
        );
      });
      const seen = record(blair);
      blair.emit(SocketEvents.CODE_RUN);
      await started;
      expect(await leave(blair)).toEqual({ ok: true });
      rejectRead();
      await quiet();
      expect(seen.received).toEqual([]);
    });

    it("drops events while the leave is held, and makes them work again when the leave fails", async () => {
      const { roomCode, blair, blairJoined } = await pair();
      let failLeave!: () => void;
      let markHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      vi.spyOn(store, "update").mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            markHeld();
            failLeave = () => reject(new Error("store down"));
          }),
      );
      const blairSees = record(blair);

      const ack = leave(blair);
      // Settled later; a failed assertion before that mustn't leave it unhandled.
      ack.catch(() => {});
      await held;
      blair.emit(SocketEvents.TESTCASE_ADD, {});
      await quiet();
      expect(blairSees.received).toEqual([]);
      failLeave();

      expect(roomLeaveAckSchema.parse(await ack)).toEqual({ ok: false });
      const room = await store.get(roomCode);
      expect(room?.users.find((user) => user.id === blairJoined.userId)).toMatchObject({
        connected: true,
        hasLeft: false,
      });
      // The same event now gets its usual reply.
      const replied = new Promise<string>((resolve) => {
        blair.onAny((event: string) => resolve(event));
      });
      blair.emit(SocketEvents.TESTCASE_ADD, {});
      await expect(replied).resolves.toEqual(expect.any(String));
      expect(blair.connected).toBe(true);
    });
  });

  describe("every room:leave gets an ack (AC-H2j, R-5)", () => {
    it("acks ok false from a socket with no seat, such as one whose join hasn't completed", async () => {
      const { roomCode, connect } = await pair();
      const stranger = await connect();

      expect(roomLeaveAckSchema.parse(await leave(stranger))).toEqual({ ok: false });
      expect((await store.get(roomCode))?.users).toHaveLength(2);
    });

    it("acks ok false when the socket has no room", async () => {
      const { connect } = await setup({ dropRoomCode: true });
      const client = await connect();

      expect(roomLeaveAckSchema.parse(await leave(client))).toEqual({ ok: false });
    });

    it("acks ok false when the room store fails, and the room is unchanged", async () => {
      const { roomCode, blair, blairJoined } = await pair();
      const before = (await store.get(roomCode))?.users.map((user) => ({ ...user }));
      vi.spyOn(store, "update").mockRejectedValueOnce(new Error("store down"));

      expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: false });

      const after = (await store.get(roomCode))?.users.map((user) => ({ ...user }));
      expect(after).toEqual(before);
      expect(after?.some((user) => user.id === blairJoined.userId)).toBe(true);
    });

    it("acks ok true for a repeated leave on the same socket after a recorded leave", async () => {
      const { blair } = await pair();

      expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: true });
      expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: true });
    });

    it("acks a leave sent with a non-object payload", async () => {
      const { roomCode, blair } = await pair();

      const ack: unknown = await blair
        .timeout(ACK_TIMEOUT_MS)
        .emitWithAck(SocketEvents.ROOM_LEAVE, "not a payload");

      expect(roomLeaveAckSchema.parse(ack)).toEqual({ ok: true });
      expect((await store.get(roomCode))?.users.map((user) => user.displayName)).toEqual(["Alex"]);
    });
  });
});

import type { UserJoinedPayload } from "@codeshare/shared";
import { roomLeaveAckSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { createLogger } from "../../lib/logger.js";
import { RoomTimers } from "../../lib/roomTimers.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { LIFECYCLE_STORE_VARIANTS, nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");
// Long, so a departure seen in a test can only come from the leave.
const GRACE_MS = 5 * 60_000;
const ACK_TIMEOUT_MS = 2_000;

describe.each(LIFECYCLE_STORE_VARIANTS)("room leave ack: $name", ({ make }) => {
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

  async function pair() {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(server.io, logger, { roomStore: store, roomTimers: timers, deadlines });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    const join = async (client: ClientSocket, displayName: string) => {
      const result = nextJoinResult(client);
      client.emit(SocketEvents.USER_JOIN, { displayName });
      const joined = await result;
      if (joined.kind !== "joined") throw new Error(`join failed: ${joined.kind}`);
      return joined.payload as UserJoinedPayload;
    };
    const alex = await connect();
    const blair = await connect();
    await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    const blairJoined = await join(blair, "Blair");
    await peerJoined;
    return { roomCode, alex, blair, blairJoined };
  }

  function collectDepartures(client: ClientSocket): unknown[] {
    const received: unknown[] = [];
    client.on(SocketEvents.USER_DEPARTED, (payload: unknown) => received.push(payload));
    return received;
  }

  it("acks the leave after it commits, so a leaver that disconnects right away is announced", async () => {
    const { alex, blair } = await pair();
    const alexDepartures = collectDepartures(alex);

    const ack: unknown = await blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
    blair.disconnect();

    expect(roomLeaveAckSchema.parse(ack)).toEqual({ ok: true });
    // Far shorter than the grace period, so only the leave can have sent it.
    await vi.waitFor(() => expect(alexDepartures).toHaveLength(1), { timeout: 1_000 });
  });

  it("acks a repeated leave without a second notice", async () => {
    const { alex, blair } = await pair();
    const alexDepartures = collectDepartures(alex);

    await blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
    const second: unknown = await blair
      .timeout(ACK_TIMEOUT_MS)
      .emitWithAck(SocketEvents.ROOM_LEAVE);

    expect(roomLeaveAckSchema.parse(second)).toEqual({ ok: true });
    expect(alexDepartures).toHaveLength(1);
  });

  it("acks with ok false when the leave can't be saved", async () => {
    const { alex, blair } = await pair();
    const alexDepartures = collectDepartures(alex);
    vi.spyOn(store, "update").mockRejectedValueOnce(new Error("store down"));

    const ack: unknown = await blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);

    expect(roomLeaveAckSchema.parse(ack)).toEqual({ ok: false });
    expect(alexDepartures).toEqual([]);
  });

  it("ignores a non-function last argument and still records the leave", async () => {
    const { alex, blair } = await pair();
    const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);

    blair.emit(SocketEvents.ROOM_LEAVE, { not: "a callback" });

    await expect(departed).resolves.toBeDefined();
  });

  it("acks ok true for 2 leaves sent back to back, with 1 notice", async () => {
    const { roomCode, alex, blair } = await pair();
    const alexDepartures = collectDepartures(alex);

    const acks: unknown[] = await Promise.all([
      blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE),
      blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE),
    ]);

    expect(acks.map((ack) => roomLeaveAckSchema.parse(ack))).toEqual([{ ok: true }, { ok: true }]);
    await vi.waitFor(() => expect(alexDepartures).toHaveLength(1));
    expect((await store.get(roomCode))?.users.map((user) => user.displayName)).toEqual(["Alex"]);
  });

  it("sends no user:left when the leaver's socket closes after the leave", async () => {
    const { alex, blair } = await pair();
    const lefts: unknown[] = [];
    alex.on(SocketEvents.USER_LEFT, (payload: unknown) => lefts.push(payload));

    await blair.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
    blair.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(lefts).toEqual([]);
  });
});

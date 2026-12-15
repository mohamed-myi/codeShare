import type { EventRejectedPayload, UserJoinedPayload } from "@codeshare/shared";
import { JOIN_REJECTION_CODES, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlineScheduler } from "../../lib/deadlines/deadline.js";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { RoomTimers } from "../../lib/roomTimers.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { observeRoomStore } from "../../models/observedRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { type RecordingScheduler, recordingScheduler } from "../helpers/roomDeadlineHarness.js";
import {
  type CapturedLogs,
  captureLogs,
  countEvents,
  type JoinResult,
  nextJoinResult,
} from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const GRACE_MS = 10_000;
const JOIN_UNAVAILABLE = "Joining is unavailable right now. Try again shortly.";
const ROOM_UNAVAILABLE = "The room is unavailable right now. Try again shortly.";
const SESSION_ACTIVE = "This session is already open in another tab.";
// Sum of the disconnect retry delays, plus slack.
const ALL_DISCONNECT_RETRIES_MS = 16_000;

interface Outage {
  get: boolean;
  update: boolean;
}

/**
 * A MemoryRoomStore whose reads or writes can be switched to reject, like a store outage.
 * A removal clears the room's timers, as the runtime's cleanup does.
 */
function storeWithOutage(outage: Outage, timers: RoomTimers): RoomStore {
  const store = observeRoomStore(
    new MemoryRoomStore({ roomOptions: { gracePeriodMs: GRACE_MS } }),
    {
      onCreated: () => {},
      onDestroyed: (code) => timers.clearRoom(code),
    },
  );
  const unavailable = () => Promise.reject(new Error("store unavailable"));
  return {
    create: (mode) => store.create(mode),
    get: (code) => (outage.get ? unavailable() : store.get(code)),
    update: (code, mutate) => (outage.update ? unavailable() : store.update(code, mutate)),
    destroyIf: (code, check) => (outage.update ? unavailable() : store.destroyIf(code, check)),
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
  };
}

describe("room lifecycle when the room store fails", () => {
  let outage: Outage;
  let store: RoomStore;
  let timers: RoomTimers;
  let logs: CapturedLogs;
  let cleanup: (() => Promise<void>) | undefined;
  let deadlines: MemoryDeadlineScheduler | undefined;
  let recorded: RecordingScheduler | undefined;
  // The next schedule calls that reject, like a scheduler outage.
  let scheduleFailures = 0;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    scheduleFailures = 0;
    outage = { get: false, update: false };
    timers = new RoomTimers();
    store = storeWithOutage(outage, timers);
    logs = captureLogs();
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

  async function setup() {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    deadlines = new MemoryDeadlineScheduler({ logger: logs.logger });
    recorded = recordingScheduler(withFailingSchedules(deadlines));
    setupSocketIO(server.io, logs.logger, {
      roomStore: store,
      roomTimers: timers,
      deadlines: recorded,
    });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    return { roomCode, client: await connect(), connect, io: server.io };
  }

  function withFailingSchedules(inner: DeadlineScheduler): DeadlineScheduler {
    return {
      schedule: (deadline) => {
        if (scheduleFailures === 0) return inner.schedule(deadline);
        scheduleFailures -= 1;
        return Promise.reject(new Error("scheduler unavailable"));
      },
      cancel: (key) => inner.cancel(key),
      cancelRoom: (roomCode) => inner.cancelRoom(roomCode),
      start: (handler) => inner.start(handler),
      stop: () => inner.stop(),
    };
  }

  /** Due times of every grace schedule call for the user, failed ones included. */
  function graceDueAts(userId: string): number[] {
    return (recorded?.scheduled ?? [])
      .filter((deadline) => deadline.kind === "grace_expiry" && deadline.subject === userId)
      .map((deadline) => deadline.dueAt);
  }

  async function disconnectedAt(
    roomCode: string,
    userId: string,
  ): Promise<number | null | undefined> {
    const room = await store.get(roomCode);
    return room?.users.find((user) => user.id === userId)?.disconnectedAt;
  }

  async function join(client: ClientSocket, reconnectToken?: string): Promise<UserJoinedPayload> {
    const result = await joinResult(client, reconnectToken);
    if (result.kind !== "joined") throw new Error(`join failed: ${result.kind}`);
    return result.payload;
  }

  function joinResult(client: ClientSocket, reconnectToken?: string): Promise<JoinResult> {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice", reconnectToken });
    return result;
  }

  function loggedEvents(): unknown[] {
    return logs.entries().map((entry) => entry.event);
  }

  function countLogged(event: string): number {
    return loggedEvents().filter((logged) => logged === event).length;
  }

  /** Leaves Alice seated as connected after her socket closed, as every disconnect write failed. */
  async function leaveGhost(roomCode: string, client: ClientSocket): Promise<UserJoinedPayload> {
    const joined = await join(client);
    outage.update = true;
    client.disconnect();
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_failed"));
    await vi.advanceTimersByTimeAsync(ALL_DISCONNECT_RETRIES_MS);
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_retries_exhausted"));
    expect(countLogged("room_disconnect_failed")).toBe(5);
    outage.update = false;
    expect((await store.get(roomCode))?.users[0]?.connected).toBe(true);
    return joined;
  }

  it.each([
    ["reads", { get: true, update: false }],
    ["writes", { get: false, update: true }],
  ])("rejects a join when the store %s fail", async (_label, failing) => {
    const { client } = await setup();
    Object.assign(outage, failing);

    const rejected = waitForEvent<EventRejectedPayload>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    expect(await rejected).toEqual({
      event: SocketEvents.USER_JOIN,
      reason: JOIN_UNAVAILABLE,
      code: JOIN_REJECTION_CODES.JOIN_UNAVAILABLE,
    });
    expect(loggedEvents()).toContain("room_join_failed");
  });

  it("rejects a room event when the auth middleware can't read the room", async () => {
    const { client } = await setup();
    await join(client);
    outage.get = true;

    const rejected = waitForEvent<EventRejectedPayload>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.TESTCASE_ADD, { input: {}, expectedOutput: 1 });

    expect(await rejected).toEqual({ event: SocketEvents.TESTCASE_ADD, reason: ROOM_UNAVAILABLE });
  });

  it("logs a failed disconnect without an unhandled rejection", async () => {
    const { client } = await setup();
    await join(client);
    outage.update = true;

    client.disconnect();

    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_failed"));
  });

  it("retries a failed grace expiry until the store answers", async () => {
    const { roomCode, client } = await setup();
    await join(client);
    client.disconnect();
    await vi.waitFor(async () =>
      expect((await store.get(roomCode))?.users[0]?.connected).toBe(false),
    );
    outage.update = true;

    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(() => expect(loggedEvents()).toContain("deadline_handler_failed"));
    outage.update = false;
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });

  it("retries a failed disconnect until the store answers, then tells the other user", async () => {
    const { roomCode, client: alice, connect } = await setup();
    const bob = await connect();
    await join(alice);
    await join(bob);
    const leftCount = countEvents(bob, SocketEvents.USER_LEFT);
    outage.update = true;

    alice.disconnect();
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_failed"));
    outage.update = false;
    await vi.advanceTimersByTimeAsync(600);

    await vi.waitFor(() => expect(leftCount()).toBe(1));
    const room = await store.get(roomCode);
    expect(room?.users.find((user) => user.displayName === "Alice")?.connected).toBe(false);
    expect(deadlines?.pendingCount()).toBe(1);
    expect(loggedEvents()).not.toContain("room_disconnect_retries_exhausted");
  });

  it("ends the grace period a grace period after the disconnect, though the write was retried", async () => {
    const { roomCode, client: alice, connect } = await setup();
    const aliceJoined = await join(alice);
    await join(await connect());
    outage.update = true;

    alice.disconnect();
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_failed"));
    outage.update = false;
    await vi.advanceTimersByTimeAsync(600);

    await vi.waitFor(() => expect(graceDueAts(aliceJoined.userId)).toHaveLength(1));
    const leftAt = (await disconnectedAt(roomCode, aliceJoined.userId)) ?? Number.NaN;
    expect(graceDueAts(aliceJoined.userId)).toEqual([leftAt + GRACE_MS]);
  });

  it("keeps the grace end when starting the grace period is retried", async () => {
    const { roomCode, client: alice, connect } = await setup();
    const aliceJoined = await join(alice);
    await join(await connect());
    scheduleFailures = 1;

    alice.disconnect();
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_grace_schedule_failed"));
    await vi.advanceTimersByTimeAsync(600);

    await vi.waitFor(() => expect(deadlines?.pendingCount()).toBe(1));
    const dueAt = ((await disconnectedAt(roomCode, aliceJoined.userId)) ?? Number.NaN) + GRACE_MS;
    expect(graceDueAts(aliceJoined.userId)).toEqual([dueAt, dueAt]);
  });

  it("gives the seat back to its owner after every disconnect retry failed", async () => {
    const { roomCode, client: alice, connect } = await setup();
    const aliceJoined = await leaveGhost(roomCode, alice);

    const returned = await join(await connect(), aliceJoined.reconnectToken);

    expect(returned.userId).toBe(aliceJoined.userId);
    expect((await store.get(roomCode))?.users).toHaveLength(1);
  });

  it("doesn't give a seat back when the room's sockets can't be listed", async () => {
    const { roomCode, client: alice, connect, io } = await setup();
    const aliceJoined = await leaveGhost(roomCode, alice);
    vi.spyOn(io, "in").mockReturnValue({
      fetchSockets: () => Promise.reject(new Error("adapter unavailable")),
    } as unknown as ReturnType<typeof io.in>);

    const result = await joinResult(await connect(), aliceJoined.reconnectToken);

    expect(result).toEqual({ kind: "rejected", reason: SESSION_ACTIVE });
    expect(loggedEvents()).toContain("room_live_sockets_unavailable");
    expect((await store.get(roomCode))?.users).toHaveLength(1);
  });

  it("stops retrying a failed disconnect when the room is destroyed", async () => {
    const { roomCode, client } = await setup();
    await join(client);
    outage.update = true;
    client.disconnect();
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_disconnect_failed"));

    await store.destroy(roomCode);
    await vi.advanceTimersByTimeAsync(ALL_DISCONNECT_RETRIES_MS);

    expect(countLogged("room_disconnect_failed")).toBe(1);
    expect(loggedEvents()).not.toContain("room_disconnect_retries_exhausted");
  });
});

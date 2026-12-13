import type { UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents, userDepartedPayloadSchema } from "@codeshare/shared";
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
const GRACE_MS = 10_000;

describe.each(LIFECYCLE_STORE_VARIANTS)("user departed: $name", ({ make }) => {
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

  async function setup() {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    // Built after the fake timers, so its clock is the fake one.
    deadlines = new MemoryDeadlineScheduler({ logger });
    setupSocketIO(server.io, logger, { roomStore: store, roomTimers: timers, deadlines });
    return { roomCode, port: server.port };
  }

  async function connect(port: number, roomCode: string): Promise<ClientSocket> {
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

  /** Collects every USER_DEPARTED payload a client receives. */
  function collectDepartures(client: ClientSocket): unknown[] {
    const received: unknown[] = [];
    client.on(SocketEvents.USER_DEPARTED, (payload: unknown) => received.push(payload));
    return received;
  }

  async function pair() {
    const { roomCode, port } = await setup();
    const alex = await connect(port, roomCode);
    const blair = await connect(port, roomCode);
    const alexJoined = await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    const blairJoined = await join(blair, "Blair");
    await peerJoined;
    return { roomCode, port, alex, blair, alexJoined, blairJoined };
  }

  async function disconnectAndWait(roomCode: string, client: ClientSocket, userId: string) {
    client.disconnect();
    await vi.waitFor(async () => {
      const user = (await store.get(roomCode))?.users.find((candidate) => candidate.id === userId);
      expect(user?.connected ?? false).toBe(false);
    });
  }

  it("tells the others who left when a person presses Leave room", async () => {
    const { alex, blair, blairJoined } = await pair();
    const blairDepartures = collectDepartures(blair);
    const departed = waitForEvent<unknown>(alex, SocketEvents.USER_DEPARTED);

    blair.emit(SocketEvents.ROOM_LEAVE);
    const payload = await departed;

    expect(userDepartedPayloadSchema.parse(payload)).toMatchObject({
      userId: blairJoined.userId,
      displayName: "Blair",
    });
    expect(blairDepartures).toEqual([]);
  });

  it("announces a leave once, even after the leaver's socket closes and the grace period ends", async () => {
    const { roomCode, alex, blair, blairJoined } = await pair();
    const alexDepartures = collectDepartures(alex);
    const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);

    blair.emit(SocketEvents.ROOM_LEAVE);
    await departed;
    await disconnectAndWait(roomCode, blair, blairJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(async () =>
      expect(
        (await store.get(roomCode))?.users.some((user) => user.id === blairJoined.userId),
      ).toBe(false),
    );

    expect(alexDepartures).toHaveLength(1);
  });

  it("tells the others who left when a person stays disconnected past the grace period", async () => {
    const { roomCode, alex, blair, blairJoined } = await pair();
    const alexDepartures = collectDepartures(alex);

    await disconnectAndWait(roomCode, blair, blairJoined.userId);
    await vi.advanceTimersByTimeAsync(GRACE_MS / 2);
    expect(alexDepartures).toEqual([]);
    await vi.advanceTimersByTimeAsync(GRACE_MS / 2 + 50);

    await vi.waitFor(() => expect(alexDepartures).toHaveLength(1));
    expect(userDepartedPayloadSchema.parse(alexDepartures[0])).toMatchObject({
      userId: blairJoined.userId,
      displayName: "Blair",
    });
  });

  it("still sends user:left on a disconnect, and no departure for a short disconnect", async () => {
    const { roomCode, port, alex, blair, blairJoined } = await pair();
    const alexDepartures = collectDepartures(alex);
    const left = waitForEvent(alex, SocketEvents.USER_LEFT);

    await disconnectAndWait(roomCode, blair, blairJoined.userId);
    await left;
    const back = await connect(port, roomCode);
    await join(back, "Blair", blairJoined.reconnectToken);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    // A real leave afterwards still arrives, so the silence above isn't a missing feature.
    const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);
    back.emit(SocketEvents.ROOM_LEAVE);
    await departed;

    expect(alexDepartures).toHaveLength(1);
  });

  it("sends no departure for a reload, where the person comes back on a new socket", async () => {
    const { roomCode, port, alex, blair, blairJoined } = await pair();
    const alexDepartures = collectDepartures(alex);

    // A reload closes the old socket and joins again with the stored token.
    blair.disconnect();
    const reloaded = await connect(port, roomCode);
    await join(reloaded, "Blair", blairJoined.reconnectToken);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);
    reloaded.emit(SocketEvents.ROOM_LEAVE);
    await departed;

    expect(alexDepartures).toHaveLength(1);
  });

  it("ignores a leave from a socket that never joined the room", async () => {
    const { roomCode, port, alex, blair } = await pair();
    const alexDepartures = collectDepartures(alex);
    const stranger = await connect(port, roomCode);

    stranger.emit(SocketEvents.ROOM_LEAVE);
    const departed = waitForEvent(alex, SocketEvents.USER_DEPARTED);
    blair.emit(SocketEvents.ROOM_LEAVE);
    await departed;

    expect(alexDepartures).toHaveLength(1);
    expect(userDepartedPayloadSchema.parse(alexDepartures[0]).displayName).toBe("Blair");
  });
});

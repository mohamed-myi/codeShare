import type { EventRejectedPayload, UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { type CapturedLogs, captureLogs } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const GRACE_MS = 10_000;
const JOIN_UNAVAILABLE = "Joining is unavailable right now. Try again shortly.";
const ROOM_UNAVAILABLE = "The room is unavailable right now. Try again shortly.";

interface Outage {
  get: boolean;
  update: boolean;
}

/** A MemoryRoomStore whose reads or writes can be switched to reject, like a store outage. */
function storeWithOutage(outage: Outage): RoomStore {
  const store = new MemoryRoomStore();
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
  let logs: CapturedLogs;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    roomManager.configureDefaults({ gracePeriodMs: GRACE_MS });
    outage = { get: false, update: false };
    store = storeWithOutage(outage);
    logs = captureLogs();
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

  async function setup() {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
    cleanup = server.cleanup;
    setupSocketIO(server.io, logs.logger, { roomStore: store });
    const client = createTestClient(server.port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return { roomCode, client };
  }

  async function join(client: ClientSocket): Promise<UserJoinedPayload> {
    const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    return joined;
  }

  function loggedEvents(): unknown[] {
    return logs.entries().map((entry) => entry.event);
  }

  it.each([
    ["reads", { get: true, update: false }],
    ["writes", { get: false, update: true }],
  ])("rejects a join when the store %s fail", async (_label, failing) => {
    const { client } = await setup();
    Object.assign(outage, failing);

    const rejected = waitForEvent<EventRejectedPayload>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    expect(await rejected).toEqual({ event: SocketEvents.USER_JOIN, reason: JOIN_UNAVAILABLE });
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
    await vi.waitFor(() => expect(roomManager.getRoom(roomCode)?.users[0]?.connected).toBe(false));
    outage.update = true;

    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
    await vi.waitFor(() => expect(loggedEvents()).toContain("room_grace_expiry_failed"));
    outage.update = false;
    await vi.advanceTimersByTimeAsync(GRACE_MS + 50);

    await vi.waitFor(async () => expect(await store.get(roomCode)).toBeUndefined());
  });
});

import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { PendingWork } from "../../lib/pendingWork.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");

describe("Disconnect work", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  async function joinedClient(store: MemoryRoomStore, disconnectWork: PendingWork) {
    const room = await createRoomHandle(store, "collaboration");
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store, disconnectWork });
    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const joined = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joined;
    return { room, client };
  }

  /** Holds each store update until the test opens its gate. */
  function gateUpdates(store: MemoryRoomStore) {
    const gates: Array<() => void> = [];
    const update = store.update.bind(store);
    vi.spyOn(store, "update").mockImplementation(async (code, mutate) => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return update(code, mutate);
    });
    return gates;
  }

  async function isDrained(drain: Promise<void>): Promise<boolean> {
    let drained = false;
    void drain.then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return drained;
  }

  // Update 0 comes from the room handler and update 1 from the hint handler.
  it.each([
    [0, 1],
    [1, 0],
  ])("lets shutdown wait for both disconnect cleanups (update %i settles first)", async (first, last) => {
    const store = new MemoryRoomStore();
    const disconnectWork = new PendingWork();
    const { room, client } = await joinedClient(store, disconnectWork);
    const gates = gateUpdates(store);

    client.disconnect();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    const drain = disconnectWork.drain();

    expect(await isDrained(drain)).toBe(false);
    gates[first]?.();
    expect(await isDrained(drain)).toBe(false);
    gates[last]?.();
    await drain;
    expect((await room.read()).users[0]?.connected).toBe(false);
  });
});

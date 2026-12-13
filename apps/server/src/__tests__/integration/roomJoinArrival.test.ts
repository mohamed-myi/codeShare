import type { UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { LIFECYCLE_STORE_VARIANTS, nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-L26a with R-1 and R-13: the user:joined sent to the others says whether the person took a
// new seat (isArrival: true) or a seated person came back with their token (isArrival: false).

const logger = createLogger("silent");

/** Resolves with the next user:joined broadcast for another user (no reconnect token). */
function nextPresence(client: ClientSocket, userName: string): Promise<UserJoinedPayload> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(SocketEvents.USER_JOINED, onJoined);
      reject(new Error(`No user:joined for ${userName}`));
    }, 3000);
    const onJoined = (payload: UserJoinedPayload) => {
      if (payload.reconnectToken || payload.displayName !== userName) return;
      clearTimeout(timer);
      client.off(SocketEvents.USER_JOINED, onJoined);
      resolve(payload);
    };
    client.on(SocketEvents.USER_JOINED, onJoined);
  });
}

describe.each(LIFECYCLE_STORE_VARIANTS)("user:joined isArrival: $name", ({ make }) => {
  let store: RoomStore;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    store = make();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(mode: "collaboration" | "interview" = "collaboration") {
    const { roomCode } = await store.create(mode);
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    return { roomCode, connect };
  }

  async function join(
    client: ClientSocket,
    displayName: string,
    reconnectToken?: string,
  ): Promise<UserJoinedPayload> {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const settled = await result;
    if (settled.kind !== "joined") throw new Error(`join failed: ${settled.kind}`);
    return settled.payload;
  }

  it.each([
    "collaboration",
    "interview",
  ] as const)("sends isArrival: true to the others when a person takes a new seat (%s)", async (mode) => {
    const { connect } = await setup(mode);
    const alice = await connect();
    await join(alice, "Alice");
    const presence = nextPresence(alice, "Blair");

    await join(await connect(), "Blair");

    const payload = await presence;
    expect(payload.isArrival).toBe(true);
    expect(payload.reconnectToken).toBe("");
    expect(payload.yjsToken).toBe("");
  });

  it("sends isArrival: false to the others when a seated person reconnects with their token", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    await join(alice, "Alice");
    const blair = await connect();
    const arrival = nextPresence(alice, "Blair");
    const blairJoined = await join(blair, "Blair");
    expect((await arrival).isArrival).toBe(true);

    blair.disconnect();
    await vi.waitFor(async () => {
      const user = (await store.get(roomCode))?.users.find((u) => u.id === blairJoined.userId);
      expect(user?.connected).toBe(false);
    });
    const back = nextPresence(alice, "Blair");
    const rejoined = await join(await connect(), "Blair", blairJoined.reconnectToken);

    expect(rejoined.userId).toBe(blairJoined.userId);
    const payload = await back;
    expect(payload.userId).toBe(blairJoined.userId);
    expect(payload.isArrival).toBe(false);
  });

  it("sends each arrival once to the others", async () => {
    const { connect } = await setup();
    const alice = await connect();
    await join(alice, "Alice");
    const seen: UserJoinedPayload[] = [];
    alice.on(SocketEvents.USER_JOINED, (payload: UserJoinedPayload) => {
      if (!payload.reconnectToken) seen.push(payload);
    });

    await join(await connect(), "Blair");

    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.filter((payload) => payload.isArrival === true)).toHaveLength(1);
  });
});

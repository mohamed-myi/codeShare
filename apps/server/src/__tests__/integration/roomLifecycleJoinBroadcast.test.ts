import type { RoomState, UserJoinedPayload, UserLeftPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import {
  countEvents,
  LIFECYCLE_STORE_VARIANTS,
  nextJoinResult,
} from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");
const SESSION_ACTIVE = "This session is already open in another tab.";

interface UpdateHooks {
  // Runs before the next update reaches the store.
  before?: () => Promise<void>;
  // Runs after the next update committed, before its caller sees the result.
  after?: (code: string) => Promise<void>;
  // Rejects the next read once.
  failNextGet?: boolean;
}

/** Lets a test act inside a join, before or after its update commits. Each hook runs once. */
function withUpdateHooks(store: RoomStore, hooks: UpdateHooks): RoomStore {
  return {
    ...store,
    get: (code) => {
      if (!hooks.failNextGet) return store.get(code);
      hooks.failNextGet = false;
      return Promise.reject(new Error("room store unavailable"));
    },
    create: (mode) => store.create(mode),
    destroyIf: (code, check) => store.destroyIf(code, check),
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
    update: async (code, mutate) => {
      const { before, after } = hooks;
      hooks.before = undefined;
      hooks.after = undefined;
      await before?.();
      const result = await store.update(code, mutate);
      await after?.(code);
      return result;
    },
  };
}

describe.each(LIFECYCLE_STORE_VARIANTS)("room lifecycle join broadcasts: $name", ({ make }) => {
  let store: RoomStore;
  let hooks: UpdateHooks;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    hooks = {};
    store = withUpdateHooks(make(), hooks);
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(): Promise<{
    roomCode: string;
    io: Server;
    connect: () => Promise<ClientSocket>;
  }> {
    const { roomCode } = await store.create("collaboration");
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store });
    const connect = async () => {
      const client = createTestClient(server.port, roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    return { roomCode, io: server.io, connect };
  }

  async function join(client: ClientSocket, displayName: string): Promise<UserJoinedPayload> {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    const settled = await result;
    if (settled.kind !== "joined") throw new Error(`join failed: ${settled.kind}`);
    return settled.payload;
  }

  it.each([
    ["the room is full", true],
    ["the session is open on another socket", false],
  ])("sends no room broadcast to a join that is turned away because %s", async (_label, full) => {
    const { roomCode, io, connect } = await setup();
    const alice = await connect();
    const aliceJoined = await join(alice, "Alice");
    if (full) await join(await connect(), "Bob");
    const carol = await connect();
    const aliceBroadcasts = countEvents(alice, SocketEvents.YJS_TOKEN_ROTATED);
    const carolBroadcasts = countEvents(carol, SocketEvents.YJS_TOKEN_ROTATED);
    let release = () => {};
    let held = false;
    hooks.before = () =>
      new Promise<void>((resolve) => {
        held = true;
        release = resolve;
      });

    const result = nextJoinResult(carol);
    carol.emit(
      SocketEvents.USER_JOIN,
      full
        ? { displayName: "Carol" }
        : { displayName: "Alice", reconnectToken: aliceJoined.reconnectToken },
    );
    await vi.waitFor(() => expect(held).toBe(true));
    io.to(roomCode).emit(SocketEvents.YJS_TOKEN_ROTATED, { yjsToken: "f".repeat(32) });
    await vi.waitFor(() => expect(aliceBroadcasts()).toBe(1));
    release();

    expect(await result).toEqual(
      full ? { kind: "full" } : { kind: "rejected", reason: SESSION_ACTIVE },
    );
    expect(carolBroadcasts()).toBe(0);
  });

  it("sends a joiner the state and Yjs token from changes that commit before it joins the Socket.io room", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
    // Another instance rotates the token and adds a test case right after the seat commits.
    hooks.after = (code) =>
      store
        .update(code, (room) => {
          room.rotateYjsToken();
          room.customTestCases = [{ input: { nums: [1] }, expectedOutput: 1 }];
        })
        .then(() => undefined);

    const aliceJoined = await join(alice, "Alice");

    const room = await store.get(roomCode);
    expect(aliceJoined.yjsToken).toBe(room?.yjsToken);
    expect((await sync).customTestCases).toEqual([{ input: { nums: [1] }, expectedOutput: 1 }]);
  });

  it("sends the joiner its committed seat when the read after the Socket.io join fails", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
    hooks.after = async () => {
      hooks.failNextGet = true;
    };

    const aliceJoined = await join(alice, "Alice");

    expect(hooks.failNextGet).toBe(false);
    expect((await sync).users.map((user) => user.id)).toEqual([aliceJoined.userId]);
    expect(aliceJoined.yjsToken).toBe((await store.get(roomCode))?.yjsToken);
  });

  it("sends the joiner the store version of the state its sync was read from", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
    // Another instance changes the room right after the seat commits.
    hooks.after = (code) =>
      store
        .update(code, (room) => {
          room.hintsUsed += 1;
        })
        .then(() => undefined);

    const aliceJoined = await join(alice, "Alice");

    expect((await sync).stateVersion).toBe(2);
    expect(aliceJoined.stateVersion).toBe(2);
    expect((await store.get(roomCode))?.version).toBe(2);
  });

  it("tells the room about a join with the version of the join's state", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    await join(alice, "Alice");
    const presence = waitForEvent<UserJoinedPayload>(alice, SocketEvents.USER_JOINED);

    await join(await connect(), "Bob");

    expect((await presence).stateVersion).toBe((await store.get(roomCode))?.version);
    expect((await presence).stateVersion).toBe(2);
  });

  it("tells the room about a disconnect with the version of its commit", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    await join(alice, "Alice");
    const bob = await connect();
    await join(bob, "Bob");
    const left = waitForEvent<UserLeftPayload>(alice, SocketEvents.USER_LEFT);

    bob.disconnect();

    // The hint handler's disconnect update may commit first.
    const version = (await left).stateVersion ?? 0;
    expect(version).toBeGreaterThan(2);
    await vi.waitFor(async () => expect((await store.get(roomCode))?.version).toBe(4));
    expect(version).toBeLessThanOrEqual(4);
  });

  it("sends the committed seat's version when the read after the Socket.io join fails", async () => {
    const { roomCode, connect } = await setup();
    const alice = await connect();
    const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
    hooks.after = async () => {
      hooks.failNextGet = true;
    };

    await join(alice, "Alice");

    expect((await sync).stateVersion).toBe(1);
    expect((await store.get(roomCode))?.version).toBe(1);
  });
});

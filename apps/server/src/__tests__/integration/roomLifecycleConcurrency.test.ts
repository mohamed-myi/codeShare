import type { RoomMode, UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { roomManager } from "../../models/RoomManager.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import {
  type JoinResult,
  LIFECYCLE_STORE_VARIANTS,
  nextJoinResult,
} from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");

describe.each(LIFECYCLE_STORE_VARIANTS)("room lifecycle concurrency: $name", ({ make }) => {
  let store: RoomStore;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    store = make();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    roomManager.resetRooms();
    roomManager.resetDefaults();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(mode: RoomMode = "collaboration") {
    const { roomCode } = await store.create(mode);
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store });
    return { roomCode, port: server.port };
  }

  async function connect(port: number, roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  async function joinAll(
    joiners: ClientSocket[],
    payload: (index: number) => { displayName: string; reconnectToken?: string },
  ): Promise<JoinResult[]> {
    const results = joiners.map((client) => nextJoinResult(client));
    joiners.forEach((client, index) => {
      client.emit(SocketEvents.USER_JOIN, payload(index));
    });
    return Promise.all(results);
  }

  function joinedPayloads(results: JoinResult[]): UserJoinedPayload[] {
    return results.flatMap((result) => (result.kind === "joined" ? [result.payload] : []));
  }

  it("never seats more than 2 users when 5 sockets join at once", async () => {
    const { roomCode, port } = await setup();
    const joiners = await Promise.all(Array.from({ length: 5 }, () => connect(port, roomCode)));

    const results = await joinAll(joiners, (index) => ({ displayName: `User ${index}` }));

    expect(joinedPayloads(results)).toHaveLength(2);
    expect(results.filter((result) => result.kind === "full")).toHaveLength(3);
    expect((await store.get(roomCode))?.users).toHaveLength(2);
  });

  it("gives 1 interviewer and 1 candidate when 2 sockets join a Mock Interview room at once", async () => {
    const { roomCode, port } = await setup("interview");
    const joiners = await Promise.all([connect(port, roomCode), connect(port, roomCode)]);

    const results = await joinAll(joiners, (index) => ({ displayName: `User ${index}` }));

    const roles = joinedPayloads(results).map((payload) => payload.role);
    expect(roles.sort()).toEqual(["candidate", "interviewer"]);
  });

  it("adds 1 user when the same socket sends user:join twice at once", async () => {
    const { roomCode, port } = await setup();
    const alice = await connect(port, roomCode);
    const payloads: UserJoinedPayload[] = [];
    alice.on(SocketEvents.USER_JOINED, (payload: UserJoinedPayload) => payloads.push(payload));

    alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await vi.waitFor(() => expect(payloads).toHaveLength(2));

    expect(new Set(payloads.map((payload) => payload.userId)).size).toBe(1);
    expect((await store.get(roomCode))?.users).toHaveLength(1);
  });

  it("gives 1 session when 2 sockets reconnect with the same token at once", async () => {
    const { roomCode, port } = await setup();
    const [alice, bob] = await Promise.all([connect(port, roomCode), connect(port, roomCode)]);
    const [aliceJoined] = joinedPayloads(await joinAll([alice], () => ({ displayName: "Alice" })));
    await joinAll([bob], () => ({ displayName: "Bob" }));

    const left = waitForEvent(bob, SocketEvents.USER_LEFT);
    alice.disconnect();
    await left;

    const returning = await Promise.all([connect(port, roomCode), connect(port, roomCode)]);
    const results = await joinAll(returning, () => ({
      displayName: "Alice",
      reconnectToken: aliceJoined.reconnectToken,
    }));

    const restored = joinedPayloads(results);
    expect(restored).toHaveLength(1);
    expect(restored[0].userId).toBe(aliceJoined.userId);
    expect(results.filter((result) => result.kind === "full")).toHaveLength(1);

    const room = await store.get(roomCode);
    const winner = returning[results.findIndex((result) => result.kind === "joined")];
    expect(room?.users).toHaveLength(2);
    expect(room?.users.find((user) => user.id === aliceJoined.userId)?.socketId).toBe(winner.id);
  });
});

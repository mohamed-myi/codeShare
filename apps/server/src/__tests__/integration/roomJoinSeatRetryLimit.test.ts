import { type EventRejectedPayload, JOIN_REJECTION_CODES, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEAT_RETRY_LIMIT } from "../../handlers/roomJoinLimit.js";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import type { InstanceIdentity, InstanceLiveness } from "../../models/connectionOwner.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { type JoinResult, nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const SELF = "instance-self";
const OTHER = "instance-other";
const TOO_MANY = "Too many join attempts";
const logger = createLogger("silent");

interface ServerOptions {
  joinAttemptsPerHour?: number;
  ipRateLimiter?: RateLimitConsumer;
}

describe("join limit for retries on a seat another tab or instance holds", () => {
  let store: MemoryRoomStore;
  let room: RoomHandle;
  let others: InstanceLiveness;
  let beating: boolean;
  let port = 0;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(async () => {
    store = new MemoryRoomStore();
    room = await createRoomHandle(store, "collaboration");
    others = "alive";
    beating = true;
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  async function startServer({ joinAttemptsPerHour, ipRateLimiter }: ServerOptions = {}) {
    const instance: InstanceIdentity = {
      id: SELF,
      isBeating: () => beating,
      canBindUsers: () => beating,
      liveness: vi.fn(async () => others),
    };
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomStore: store,
      instance,
      ...(ipRateLimiter ? { ipRateLimiter } : { rateLimits: { joinAttemptsPerHour } }),
    });
    port = server.port;
  }

  /** Alice is marked connected on another instance, as while it runs or after it crashed. */
  function seatAliceOnOther(): Promise<string> {
    return room.edit((draft) => {
      const user = draft.addUser("Alice", "peer", "socket-on-other-instance");
      draft.bindUserInstance(user.id, OTHER);
      return user.reconnectToken;
    });
  }

  async function join(displayName: string, reconnectToken?: string): Promise<JoinResult> {
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return send(client, displayName, reconnectToken);
  }

  async function send(client: ClientSocket, displayName: string, reconnectToken?: string) {
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    return result;
  }

  async function refusalCode(client: ClientSocket, token: string) {
    const refused = waitForEvent<EventRejectedPayload>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice", reconnectToken: token });
    return (await refused).code;
  }

  async function connect(): Promise<ClientSocket> {
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  it("doesn't count a refusal for a held seat, but counts every other join", async () => {
    await startServer({ joinAttemptsPerHour: 1 });
    const token = await seatAliceOnOther();
    const secondTab = await connect();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await refusalCode(secondTab, token)).toBe(JOIN_REJECTION_CODES.SESSION_ACTIVE);
    }

    expect((await join("Bob")).kind).toBe("joined");
    expect(await join("Carol")).toMatchObject({
      kind: "rejected",
      reason: expect.stringContaining(TOO_MANY),
    });
  });

  it.each([
    ["differently cased", (token: string) => token.toUpperCase()],
    ["malformed", () => "not-a-token"],
    ["unknown", () => "deadbeefdeadbeefdeadbeefdeadbeef"],
  ])("counts a join with a %s token", async (_label, presented) => {
    await startServer({ joinAttemptsPerHour: 1 });
    const token = await seatAliceOnOther();
    expect((await join("Bob")).kind).toBe("joined");

    const result = await join("Mallory", presented(token));

    expect(result).toMatchObject({ kind: "rejected", reason: expect.stringContaining(TOO_MANY) });
    expect((await room.read()).users).toHaveLength(2);
  });

  it("refuses a re-seat of a dead instance's seat once the limit is reached", async () => {
    await startServer({ joinAttemptsPerHour: 1 });
    const token = await seatAliceOnOther();
    others = "dead";
    expect((await join("Bob")).kind).toBe("joined");

    const result = await join("Alice", token);

    expect(result).toMatchObject({ kind: "rejected", reason: expect.stringContaining(TOO_MANY) });
    expect((await room.read()).users[0]?.connectedInstanceId).toBe(OTHER);
  });

  it("counts a re-seat of a dead instance's seat", async () => {
    await startServer({ joinAttemptsPerHour: 2 });
    const token = await seatAliceOnOther();
    others = "dead";

    expect((await join("Alice", token)).kind).toBe("joined");
    expect((await join("Bob")).kind).toBe("joined");
    expect(await join("Carol")).toMatchObject({
      kind: "rejected",
      reason: expect.stringContaining(TOO_MANY),
    });
  });

  it("counts refusals past the retry limit for 1 token", async () => {
    await startServer({ joinAttemptsPerHour: 1 });
    const token = await seatAliceOnOther();
    const secondTab = await connect();

    for (let attempt = 0; attempt < SEAT_RETRY_LIMIT + 1; attempt += 1) {
      expect(await refusalCode(secondTab, token)).toBe(JOIN_REJECTION_CODES.SESSION_ACTIVE);
    }
    const result = await send(secondTab, "Alice", token);

    expect(result).toMatchObject({ kind: "rejected", reason: expect.stringContaining(TOO_MANY) });
  });

  it("counts a held-seat refusal when the retry limiter fails", async () => {
    const joinAttempts: string[] = [];
    await startServer({
      ipRateLimiter: {
        consume: async (bucket: string) => {
          if (bucket === "join-seat-retry") throw new Error("redis unavailable");
          if (bucket === "join-attempt") joinAttempts.push(bucket);
          return { allowed: true, retryAfterSeconds: 0 };
        },
      },
    });
    const token = await seatAliceOnOther();

    expect(await refusalCode(await connect(), token)).toBe(JOIN_REJECTION_CODES.SESSION_ACTIVE);
    expect(joinAttempts).toHaveLength(1);
  });

  it("decides the binding again after the limit check, right before the re-seat", async () => {
    await startServer({
      ipRateLimiter: {
        consume: async (bucket: string) => {
          // This instance's key ages past the binding margin during the limit check.
          if (bucket === "join-attempt") beating = false;
          return { allowed: true, retryAfterSeconds: 0 };
        },
      },
    });
    const token = await seatAliceOnOther();
    others = "dead";

    expect((await join("Alice", token)).kind).toBe("joined");
    expect((await room.read()).users[0]).toMatchObject({
      connected: true,
      connectedInstanceId: null,
    });
  });
});

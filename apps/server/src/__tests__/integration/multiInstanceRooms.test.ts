import type { UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deadInstanceRepair } from "../../lib/deadInstanceRepair.js";
import { sweepIdleRooms } from "../../lib/idleRoomSweep.js";
import { createLogger } from "../../lib/logger.js";
import { startRoomTouch } from "../../lib/roomTouch.js";
import { instanceKey } from "../../models/redisRoomStore/instanceHeartbeat.js";
import {
  type InstanceOptions,
  startInstance,
  type TestInstance,
} from "../helpers/multiInstanceFixture.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  createHeldJudge0,
  makeBoilerplate,
  makeProblem,
  makeVisibleCase,
  OLD_PROBLEM_ID,
} from "../helpers/storeHandlerFixture.js";
import { connectYjsClient } from "../helpers/yjsInstanceHelper.js";

const HEARTBEAT_TTL_MS = 900;
const SESSION_ACTIVE = "This session is already open in another tab.";
const silent = createLogger("silent");

const mockFindBoilerplate = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());
const mockFindVisible = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: { findVisible: mockFindVisible, findByProblemId: mockFindVisible },
  boilerplateRepository: { findByProblemAndLanguage: mockFindBoilerplate },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

describeWithRedis("rooms shared by 2 instances", (redis) => {
  const started: TestInstance[] = [];
  let keyPrefix = "";

  beforeEach(() => {
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    for (const instance of started.splice(0).reverse()) await instance.close();
  });

  async function instances(count: number, options: Partial<InstanceOptions> = {}) {
    keyPrefix = redis.uniqueKeyPrefix();
    const list: TestInstance[] = [];
    for (let index = 0; index < count; index += 1) {
      const instance = await startInstance({
        url: redis.url,
        keyPrefix,
        heartbeatTtlMs: HEARTBEAT_TTL_MS,
        ...options,
      });
      started.push(instance);
      list.push(instance);
    }
    return list;
  }

  function joinedToken(joined: { result: { kind: string } }): string {
    const result = joined.result as { kind: "joined"; payload: UserJoinedPayload };
    if (result.kind !== "joined" || !result.payload.reconnectToken) throw new Error("not joined");
    return result.payload.reconnectToken;
  }

  it("shows a user who joins on 1 instance to a user on the other", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    const alice = await a.join(roomCode, "Alice");
    const bobSeen = waitForEvent<UserJoinedPayload>(alice.client, SocketEvents.USER_JOINED);

    const bob = await b.join(roomCode, "Bob");

    expect(bob.result.kind).toBe("joined");
    expect((await bobSeen).displayName).toBe("Bob");
    const room = await a.runtime.store.get(roomCode);
    expect(room?.users.map((user) => user.connectedInstanceId)).toEqual([
      a.runtime.instance.id,
      b.runtime.instance.id,
    ]);
  });

  it("locks a run across instances", async () => {
    const judge0 = createHeldJudge0();
    const [a, b] = await instances(2, { deps: { judge0Client: judge0 } });
    const { roomCode } = await a.runtime.store.create("collaboration");
    const alice = await a.join(roomCode, "Alice");
    const bob = await b.join(roomCode, "Bob");
    await a.runtime.store.update(roomCode, (room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    await b.yjs.docs.replaceText(roomCode, "def two_sum(nums, target):\n    return [0, 1]\n");
    const started = waitForEvent(alice.client, SocketEvents.EXECUTION_STARTED);
    alice.client.emit(SocketEvents.CODE_RUN);
    await started;
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalledTimes(1));

    const rejected = waitForEvent<{ event: string }>(bob.client, SocketEvents.EVENT_REJECTED);
    bob.client.emit(SocketEvents.CODE_RUN);

    expect((await rejected).event).toBe(SocketEvents.CODE_RUN);
    const result = waitForEvent(alice.client, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();
    await result;
    expect(judge0.submit).toHaveBeenCalledTimes(1);
    expect((await b.runtime.store.get(roomCode))?.executionClaim).toBeNull();
  });

  it("holds a room to 2 users across instances", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    await a.join(roomCode, "Alice");
    await b.join(roomCode, "Bob");

    const cam = await a.join(roomCode, "Cam");

    expect(cam.result).toEqual({ kind: "full" });
  });

  it("counts rooms on every instance toward the room cap", async () => {
    const [a, b] = await instances(2, { config: { MAX_ACTIVE_ROOMS: 2 } });
    await a.runtime.store.create("collaboration");
    await b.runtime.store.create("collaboration");

    await expect(a.runtime.store.create("collaboration")).rejects.toThrow();
  });

  it("closes the sockets and frees the doc on the other instance when a room is destroyed", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    const bob = await b.join(roomCode, "Bob");
    await b.yjs.docs.loadDoc(roomCode);
    expect(b.yjs.registry.findDoc(roomCode)).toBeDefined();
    const closed = waitForEvent<{ reason: string }>(bob.client, SocketEvents.EVENT_REJECTED);
    const disconnected = waitForEvent(bob.client, "disconnect");

    await a.runtime.store.destroy(roomCode);

    expect((await closed).reason).toBe("This room has closed.");
    await disconnected;
    await vi.waitFor(() => expect(b.yjs.registry.findDoc(roomCode)).toBeUndefined());
  });

  it("keeps the room and releases its users when an instance shuts down", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    await a.join(roomCode, "Alice");
    await b.join(roomCode, "Bob");

    await a.runtime.shutDown();

    const room = await b.runtime.store.get(roomCode);
    expect(room?.users.map((user) => user.connected)).toEqual([false, true]);
    expect(room?.users[0]?.disconnectedAt).toEqual(expect.any(Number));
    expect(await b.redis.command.exists(instanceKey(keyPrefix, a.runtime.instance.id))).toBe(0);
  });

  it("keeps the room when its sockets close before the instance shuts down", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    await a.join(roomCode, "Alice");
    const bob = await b.join(roomCode, "Bob");
    const rejected = collectEvents(bob.client, SocketEvents.EVENT_REJECTED);

    // The graceful shutdown closes Socket.io before it releases rooms.
    a.io.local.disconnectSockets(true);
    await vi.waitFor(async () =>
      expect((await b.runtime.store.get(roomCode))?.users[0]?.connected).toBe(false),
    );
    await a.runtime.shutDown();

    const room = await b.runtime.store.get(roomCode);
    expect(room?.users.map((user) => user.connected)).toEqual([false, true]);
    expect(await b.redis.command.exists(instanceKey(keyPrefix, a.runtime.instance.id))).toBe(0);
    expect(rejected).toEqual([]);
    expect(bob.client.connected).toBe(true);
  });

  it("lets a reconnect take a crashed instance's seat only after its heartbeat expires", async () => {
    const [a, b] = await instances(2);
    const { roomCode } = await a.runtime.store.create("collaboration");
    const token = joinedToken(await a.join(roomCode, "Alice"));

    await a.crash();
    const early = await b.join(roomCode, "Alice", token);
    expect(early.result).toEqual({ kind: "rejected", reason: SESSION_ACTIVE });

    await vi.waitFor(
      async () => expect(await b.runtime.instance.liveness(a.runtime.instance.id)).toBe("dead"),
      { timeout: 5_000, interval: 100 },
    );
    const late = await b.join(roomCode, "Alice", token);

    expect(late.result.kind).toBe("joined");
    expect((await b.runtime.store.get(roomCode))?.users[0]?.connectedInstanceId).toBe(
      b.runtime.instance.id,
    );
  });

  it("releases a crashed instance's users once when 2 instances sweep, and keeps the room", async () => {
    const [a, b, c] = await instances(3);
    const { roomCode } = await a.runtime.store.create("collaboration");
    await a.join(roomCode, "Alice");
    const bob = await b.join(roomCode, "Bob");
    const left = collectEvents(bob.client, SocketEvents.USER_LEFT);
    await a.crash();
    await vi.waitFor(
      async () => expect(await b.runtime.instance.liveness(a.runtime.instance.id)).toBe("dead"),
      { timeout: 5_000, interval: 100 },
    );
    await vi.waitFor(
      async () => expect(await c.runtime.instance.liveness(a.runtime.instance.id)).toBe("dead"),
      { timeout: 5_000, interval: 100 },
    );

    await Promise.all([sweepOn(b), sweepOn(c)]);
    await Promise.all([sweepOn(b), sweepOn(c)]);

    await vi.waitFor(() => expect(left).toHaveLength(1));
    const room = await b.runtime.store.get(roomCode);
    expect(room?.users.map((user) => user.connected)).toEqual([false, true]);
    expect(left[0]).toEqual({ userId: room?.users[0]?.id });
  });

  it("keeps a room held only by an editor connection from expiring", async () => {
    const [a] = await instances(1, {
      config: { ROOM_IDLE_TTL_MS: 300, ROOM_SWEEP_INTERVAL_MS: 100 },
    });
    const held = await a.runtime.store.create("collaboration");
    const unheld = await a.runtime.store.create("collaboration");
    const editor = connectYjsClient(a.yjsUrl, held.roomCode);
    await vi.waitFor(() => expect(a.localRooms.held()).toEqual([held.roomCode]));
    const stop = startRoomTouch({
      store: a.runtime.store,
      heldRooms: () => a.localRooms.held(),
      onRoomGone: () => {},
      logger: silent,
      intervalMs: 150,
    });

    try {
      await vi.waitFor(
        async () => expect(await a.runtime.store.get(unheld.roomCode)).toBeUndefined(),
        {
          timeout: 5_000,
          interval: 100,
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(await a.runtime.store.get(held.roomCode)).toBeDefined();
    } finally {
      stop();
      editor.destroy();
    }
  });

  function sweepOn(instance: TestInstance) {
    const { store } = instance.runtime;
    return sweepIdleRooms({
      store,
      idleRoomTtlMs: 60_000,
      logger: silent,
      startRepair: deadInstanceRepair({
        store,
        instance: instance.runtime.instance,
        logger: silent,
        onUsersReleased: (roomCode, userIds) => {
          for (const userId of userIds)
            instance.io.to(roomCode).emit(SocketEvents.USER_LEFT, { userId });
        },
      }),
    });
  }
});

function collectEvents(
  client: { on(event: string, listener: (payload: unknown) => void): unknown },
  event: string,
) {
  const seen: unknown[] = [];
  client.on(event, (payload) => seen.push(payload));
  return seen;
}

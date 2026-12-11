import { SocketEvents } from "@codeshare/shared";
import { afterEach, expect, it, vi } from "vitest";
import { pendingDeadlines } from "../../lib/deadlines/__tests__/redisDeadlineTestHelpers.js";
import {
  barrier,
  collectEvents,
  joinedPayload,
  joinedToken,
} from "../helpers/multiInstanceEvents.js";
import { startInstance, type TestInstance } from "../helpers/multiInstanceFixture.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";

const HEARTBEAT_TTL_MS = 900;
const GRACE_MS = 400;
// Grace, a poll interval with jitter, and the handler.
const REMOVAL_WAIT = { timeout: 5_000, interval: 100 };
// A crash, heartbeat expiry, a sweep and a grace period in one test.
const TEST_TIMEOUT_MS = 15_000;

describeWithRedis("grace periods across 2 instances", (redis) => {
  const started: TestInstance[] = [];
  let keyPrefix = "";

  afterEach(async () => {
    for (const instance of started.splice(0).reverse()) await instance.close();
  });

  async function twoInstances(): Promise<[TestInstance, TestInstance]> {
    keyPrefix = redis.uniqueKeyPrefix();
    const start = () =>
      startInstance({
        url: redis.url,
        keyPrefix,
        heartbeatTtlMs: HEARTBEAT_TTL_MS,
        config: { ROOM_GRACE_PERIOD_MS: GRACE_MS },
      });
    const a = await start();
    started.push(a);
    const b = await start();
    started.push(b);
    return [a, b];
  }

  async function names(instance: TestInstance, roomCode: string): Promise<string[]> {
    return (
      (await instance.runtime.store.get(roomCode))?.users.map((user) => user.displayName) ?? []
    );
  }

  async function untilDead(observer: TestInstance, gone: TestInstance): Promise<void> {
    await vi.waitFor(
      async () =>
        expect(await observer.runtime.instance.liveness(gone.runtime.instance.id)).toBe("dead"),
      REMOVAL_WAIT,
    );
  }

  it(
    "removes a user who left an instance that then crashed, from the other instance",
    async () => {
      const [a, b] = await twoInstances();
      const { roomCode } = await a.runtime.store.create("collaboration");
      const alice = await a.join(roomCode, "Alice");
      const bob = await b.join(roomCode, "Bob");
      const left = collectEvents(bob.client, SocketEvents.USER_LEFT);
      const rotated = collectEvents(bob.client, SocketEvents.YJS_TOKEN_ROTATED);

      alice.client.disconnect();
      await vi.waitFor(async () => expect(await pendingDeadlines(b.redis, keyPrefix)).toBe(1));
      await a.crash();

      await vi.waitFor(async () => expect(await names(b, roomCode)).toEqual(["Bob"]), REMOVAL_WAIT);
      await barrier(bob.client, roomCode, [b]);
      expect(left).toEqual([
        { userId: joinedPayload(alice).userId, stateVersion: expect.any(Number) },
      ]);
      expect(rotated).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "removes a user the sweep released from a crashed instance after the grace period",
    async () => {
      const [a, b] = await twoInstances();
      const { roomCode } = await a.runtime.store.create("collaboration");
      const alice = await a.join(roomCode, "Alice");
      const bob = await b.join(roomCode, "Bob");
      const left = collectEvents(bob.client, SocketEvents.USER_LEFT);
      const rotated = collectEvents(bob.client, SocketEvents.YJS_TOKEN_ROTATED);

      await a.crash();
      await untilDead(b, a);
      await b.sweep();
      expect((await b.runtime.store.get(roomCode))?.users[0]?.connected).toBe(false);

      await vi.waitFor(async () => expect(await names(b, roomCode)).toEqual(["Bob"]), REMOVAL_WAIT);
      await barrier(bob.client, roomCode, [b]);
      expect(left).toEqual([
        { userId: joinedPayload(alice).userId, stateVersion: expect.any(Number) },
      ]);
      expect(rotated).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "keeps a released user who takes the seat back before the grace period ends",
    async () => {
      const [a, b] = await twoInstances();
      const { roomCode } = await a.runtime.store.create("collaboration");
      const alice = await a.join(roomCode, "Alice");
      await b.join(roomCode, "Bob");
      await a.crash();
      await untilDead(b, a);
      await b.sweep();

      const back = await b.join(roomCode, "Alice", joinedToken(alice));
      await new Promise((resolve) => setTimeout(resolve, GRACE_MS + 1_500));

      expect(joinedPayload(back).userId).toBe(joinedPayload(alice).userId);
      const room = await b.runtime.store.get(roomCode);
      expect(room?.users.map((user) => [user.displayName, user.connected])).toEqual([
        ["Alice", true],
        ["Bob", true],
      ]);
      expect(await pendingDeadlines(b.redis, keyPrefix)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});

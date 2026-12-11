import { SocketEvents } from "@codeshare/shared";
import { afterEach, expect, it, vi } from "vitest";
import { committed } from "../../lib/stateVersion.js";
import { SEAT_RELEASED_MESSAGE } from "../../middleware/authMiddleware.js";
import { heldSeats, releaseInstanceUsers } from "../../models/connectionOwner.js";
import { rejoinOnConnect } from "../helpers/multiInstanceEvents.js";
import { startInstance, type TestInstance } from "../helpers/multiInstanceFixture.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import type { JoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import { connectYjsClient } from "../helpers/yjsInstanceHelper.js";

const HEARTBEAT_TTL_MS = 900;
const GRACE_MS = 400;
const WAIT = { timeout: 5_000, interval: 50 };
// Heartbeat expiry, a sweep, reconnects and a grace period in one test.
const TEST_TIMEOUT_MS = 15_000;

describeWithRedis("a socket whose seat a peer released", (redis) => {
  const started: TestInstance[] = [];

  afterEach(async () => {
    for (const instance of started.splice(0).reverse()) await instance.close();
  });

  async function twoInstances(graceMs?: number): Promise<[TestInstance, TestInstance]> {
    const keyPrefix = redis.uniqueKeyPrefix();
    const config = graceMs === undefined ? {} : { ROOM_GRACE_PERIOD_MS: graceMs };
    for (let index = 0; index < 2; index += 1) {
      started.push(
        await startInstance({
          url: redis.url,
          keyPrefix,
          heartbeatTtlMs: HEARTBEAT_TTL_MS,
          config,
        }),
      );
    }
    return [started[0] as TestInstance, started[1] as TestInstance];
  }

  /** Alice on a, rejoining on every connect like the app; Bob on b. */
  async function aliceAndBob(a: TestInstance, b: TestInstance) {
    const { roomCode } = await a.runtime.store.create("collaboration");
    const alice = a.connect(roomCode);
    const joins = rejoinOnConnect(alice, "Alice");
    await vi.waitFor(() => expect(joins).toHaveLength(1), WAIT);
    const first = await userIdOf(joins[0]);
    await b.join(roomCode, "Bob");
    return { roomCode, alice, joins, first };
  }

  async function userIdOf(join: Promise<JoinResult> | undefined): Promise<string> {
    const result = await join;
    if (result?.kind !== "joined") throw new Error(`not joined: ${result?.kind}`);
    return result.payload.userId;
  }

  async function seatOf(instance: TestInstance, roomCode: string) {
    const user = (await instance.runtime.store.get(roomCode))?.users[0];
    return { connected: user?.connected, boundTo: user?.connectedInstanceId };
  }

  it(
    "tells the client on its next event, which rejoins and keeps its seat past the grace period",
    async () => {
      const [a, b] = await twoInstances(GRACE_MS);
      const { roomCode, alice, joins, first } = await aliceAndBob(a, b);
      // What b's sweep does once it reads a as dead.
      const snapshot = await b.runtime.store.get(roomCode);
      if (!snapshot) throw new Error("no room");
      const seats = heldSeats(snapshot, [a.runtime.instance.id]);
      const released = await b.runtime.store.update(
        roomCode,
        committed((room) => releaseInstanceUsers(room, { seats, nowMs: Date.now() })),
      );
      if (!released) throw new Error("no room");
      await b.announce(roomCode, released.value, released.stateVersion);
      const rejected = waitForEvent<{ reason: string }>(alice, SocketEvents.EVENT_REJECTED);

      alice.emit(SocketEvents.CODE_RUN);

      expect((await rejected).reason).toBe(SEAT_RELEASED_MESSAGE);
      await vi.waitFor(() => expect(joins).toHaveLength(2), WAIT);
      expect(await userIdOf(joins[1])).toBe(first);
      await new Promise((resolve) => setTimeout(resolve, GRACE_MS + 1_500));
      expect(await seatOf(a, roomCode)).toEqual({
        connected: true,
        boundTo: a.runtime.instance.id,
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reconnects every local client when a beat lands after a lapse",
    async () => {
      const [a, b] = await twoInstances();
      const { roomCode, joins, first } = await aliceAndBob(a, b);
      const editor = connectYjsClient(a.yjsUrl, roomCode);
      const statuses: string[] = [];
      editor.provider.on("status", ({ status }: { status: string }) => statuses.push(status));
      await vi.waitFor(() => expect(statuses).toContain("connected"), WAIT);

      try {
        a.setRedisReachable(false);
        await vi.waitFor(
          async () => expect(await b.runtime.instance.liveness(a.runtime.instance.id)).toBe("dead"),
          WAIT,
        );
        await b.sweep();
        expect((await seatOf(b, roomCode)).connected).toBe(false);
        statuses.length = 0;
        a.setRedisReachable(true);

        await vi.waitFor(() => expect(joins).toHaveLength(2), WAIT);
        expect(await userIdOf(joins[1])).toBe(first);
        expect(await seatOf(a, roomCode)).toEqual({
          connected: true,
          boundTo: a.runtime.instance.id,
        });
        await vi.waitFor(() => expect(statuses.at(-1)).toBe("connected"), WAIT);
        expect(statuses[0]).toBe("disconnected");
      } finally {
        editor.destroy();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

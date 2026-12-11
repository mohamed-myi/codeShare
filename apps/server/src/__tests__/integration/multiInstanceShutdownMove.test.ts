import { type RoomState, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { barrier, collectEvents, rejoinOnConnect } from "../helpers/multiInstanceEvents.js";
import { startInstance, type TestInstance } from "../helpers/multiInstanceFixture.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import type { JoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient } from "../helpers/socketTestHelper.js";
import {
  makeBoilerplate,
  makeProblem,
  makeVisibleCase,
  OLD_PROBLEM_ID,
} from "../helpers/storeHandlerFixture.js";
import { startTcpProxy, type TcpProxy } from "../helpers/tcpProxy.js";

const HEARTBEAT_TTL_MS = 900;
const WAIT = { timeout: 5_000, interval: 50 };
const TEST_TIMEOUT_MS = 15_000;

const mockFindBoilerplate = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());
const mockFindVisible = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: { findVisible: mockFindVisible, findByProblemId: mockFindVisible },
  boilerplateRepository: { findByProblemAndLanguage: mockFindBoilerplate },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

describeWithRedis("a client of an instance that shuts down", (redis) => {
  const started: TestInstance[] = [];
  let proxy: TcpProxy | undefined;
  let alice: ClientSocket | undefined;

  beforeEach(() => {
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    alice?.disconnect();
    await proxy?.close();
    for (const instance of started.splice(0).reverse()) await instance.close();
  });

  async function twoInstances(): Promise<[TestInstance, TestInstance]> {
    const keyPrefix = redis.uniqueKeyPrefix();
    for (let index = 0; index < 2; index += 1) {
      started.push(
        await startInstance({ url: redis.url, keyPrefix, heartbeatTtlMs: HEARTBEAT_TTL_MS }),
      );
    }
    return [started[0] as TestInstance, started[1] as TestInstance];
  }

  async function userIdOf(join: Promise<JoinResult> | undefined): Promise<string> {
    const result = await join;
    if (result?.kind !== "joined") throw new Error(`not joined: ${result?.kind}`);
    return result.payload.userId;
  }

  /** The graceful shutdown's room steps, in its order. Sockets close without a disconnect packet. */
  async function shutDownGracefully(instance: TestInstance): Promise<void> {
    await instance.runtime.releaseUsers(instance.announce);
    await instance.runtime.deadlines.stop();
    await new Promise<void>((resolve) => instance.io.close(() => resolve()));
    await instance.runtime.shutDown();
  }

  it(
    "reconnects on its own to the other instance and keeps its seat, user id and room state",
    async () => {
      const [a, b] = await twoInstances();
      const { roomCode } = await a.runtime.store.create("collaboration");
      // A load balancer in front of both instances, sending new connections to a for now.
      proxy = await startTcpProxy(a.port);
      alice = createTestClient(proxy.port, roomCode, {
        reconnectionDelay: 50,
        reconnectionDelayMax: 100,
      });
      const joins = rejoinOnConnect(alice, "Alice");
      const syncs = collectEvents(alice, SocketEvents.ROOM_SYNC) as RoomState[];
      const aliceSawLeft = collectEvents(alice, SocketEvents.USER_LEFT);
      await vi.waitFor(() => expect(joins).toHaveLength(1), WAIT);
      const first = await userIdOf(joins[0]);
      const bob = await b.join(roomCode, "Bob");
      const bobSawLeft = collectEvents(bob.client, SocketEvents.USER_LEFT);
      await a.runtime.store.update(roomCode, (room) => {
        room.problemId = OLD_PROBLEM_ID;
      });

      proxy.setTarget(b.port);
      await shutDownGracefully(a);

      await vi.waitFor(() => expect(joins).toHaveLength(2), WAIT);
      expect(await userIdOf(joins[1])).toBe(first);
      const seat = (await b.runtime.store.get(roomCode))?.users[0];
      expect(seat).toMatchObject({ connected: true, connectedInstanceId: b.runtime.instance.id });
      await vi.waitFor(() => expect(syncs.at(-1)?.problemId).toBe(OLD_PROBLEM_ID), WAIT);
      await barrier(alice, roomCode, [b]);
      await barrier(bob.client, roomCode, [b]);
      expect(aliceSawLeft).toEqual([]);
      expect(bobSawLeft).toEqual([{ userId: first, stateVersion: expect.any(Number) }]);
    },
    TEST_TIMEOUT_MS,
  );
});

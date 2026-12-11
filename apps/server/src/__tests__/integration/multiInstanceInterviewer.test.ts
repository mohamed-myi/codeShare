import {
  type InterviewerMessage,
  type InterviewerStatePayload,
  SocketEvents,
} from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  interviewerLeaseKey,
  interviewerStateKey,
} from "../../services/interviewer/redisInterviewerStore.js";
import type { SocketIODeps } from "../../ws/socketio.js";
import { barrier, collectEvents } from "../helpers/multiInstanceEvents.js";
import { startInstance, type TestInstance } from "../helpers/multiInstanceFixture.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  makeBoilerplate,
  makeProblem,
  makeVisibleCase,
  OLD_PROBLEM_ID,
} from "../helpers/storeHandlerFixture.js";

const HEARTBEAT_TTL_MS = 900;
// Expires within the wait.
const LEASE_TTL_MS = 1_500;
const WAIT = { timeout: 5_000, interval: 50 };
const TEST_TIMEOUT_MS = 15_000;

const askResponse = JSON.stringify({ action: "ask", message: "Why that?", lineRef: null });

type Complete = NonNullable<SocketIODeps["openaiComplete"]>;

const mockFindBoilerplate = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());
const mockFindVisible = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: { findVisible: mockFindVisible, findByProblemId: mockFindVisible },
  boilerplateRepository: { findByProblemAndLanguage: mockFindBoilerplate },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

describeWithRedis("the AI interviewer on 2 instances with the Redis room store", (redis) => {
  const started: TestInstance[] = [];
  let keyPrefix = "";

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    for (const instance of started.splice(0).reverse()) await instance.close();
  });

  /** An instance whose interviewer asks its own model, so each call shows where it ran. */
  async function startWith(
    complete: Complete,
    interviewerLeaseTtlMs = LEASE_TTL_MS,
  ): Promise<TestInstance> {
    const instance = await startInstance({
      url: redis.url,
      keyPrefix,
      heartbeatTtlMs: HEARTBEAT_TTL_MS,
      interviewerLeaseTtlMs,
      deps: { openaiComplete: complete, enableInterviewer: true },
    });
    started.push(instance);
    return instance;
  }

  /** A room on a problem, with the interviewer turned on by a user of the first instance. */
  async function interviewOn(first: TestInstance) {
    const { roomCode } = await first.runtime.store.create("collaboration");
    await first.runtime.store.update(roomCode, (room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    const alice = await first.join(roomCode, "Alice");
    const intro = waitForEvent<InterviewerMessage>(alice.client, SocketEvents.INTERVIEWER_MESSAGE);
    alice.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await intro;
    return roomCode;
  }

  function rejectionOf(client: ClientSocket, event: string) {
    return waitForEvent<{ event: string; reason: string }>(client, SocketEvents.EVENT_REJECTED, {
      accept: (rejection) => rejection.event === event,
    });
  }

  async function interviewerKeyCount(instance: TestInstance, roomCode: string): Promise<number> {
    return instance.redis.command.exists([
      interviewerStateKey(keyPrefix, roomCode),
      interviewerLeaseKey(keyPrefix, roomCode),
    ]);
  }

  it(
    "takes over a crashed instance's interview with its transcript and budget",
    async () => {
      const firstModel = vi.fn<Complete>().mockResolvedValue(askResponse);
      const secondModel = vi.fn<Complete>().mockResolvedValue(askResponse);
      const first = await startWith(firstModel);
      const second = await startWith(secondModel);
      const roomCode = await interviewOn(first);
      expect(first.interviewers?.isRunning(roomCode)).toBe(true);

      const bob = await second.join(roomCode, "Bob");
      const messages = collectEvents(bob.client, SocketEvents.INTERVIEWER_MESSAGE);
      bob.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "A hash map." });
      // The echo and the reply, from the runner on the first instance.
      await vi.waitFor(() => expect(messages).toHaveLength(2), WAIT);
      expect(firstModel).toHaveBeenCalledTimes(1);
      expect(second.interviewers?.isRunning(roomCode)).toBe(false);

      // Only states sent after this, so the first one comes from the takeover.
      await barrier(bob.client, roomCode, [first, second]);
      const states = collectEvents(bob.client, SocketEvents.INTERVIEWER_STATE);
      let resumedAt = 0;
      bob.client.once(SocketEvents.INTERVIEWER_STATE, () => {
        resumedAt = Date.now();
      });
      const askedAt = Date.now();
      const leaseTtl = await second.redis.command.pTTL(interviewerLeaseKey(keyPrefix, roomCode));
      expect(leaseTtl).toBeGreaterThan(0);
      // The earliest expiry: a renewal before the crash only moves it later.
      const leaseExpiresAt = askedAt + leaseTtl;
      await first.crash();
      await vi.waitFor(() => expect(states).toHaveLength(1), WAIT);
      // No release landed: the second instance waited for the lease to expire.
      expect(resumedAt).toBeGreaterThanOrEqual(leaseExpiresAt);
      const resumed = states[0] as InterviewerStatePayload;
      expect(second.interviewers?.isRunning(roomCode)).toBe(true);
      expect(resumed.transcript.map((message) => message.role)).toEqual([
        "interviewer",
        "user",
        "interviewer",
      ]);
      expect(resumed.transcript.slice(1)).toEqual(messages);
      expect(resumed.interventionsUsed).toBe(1);

      bob.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Then the complement." });
      await vi.waitFor(() => expect(messages).toHaveLength(4), WAIT);
      expect(secondModel).toHaveBeenCalledTimes(1);
      expect(firstModel).toHaveBeenCalledTimes(1);
      const room = await second.runtime.store.get(roomCode);
      expect(room?.interviewerInterventionsUsed).toBe(2);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "deletes the interviewer keys where the room was destroyed and stops the runner elsewhere",
    async () => {
      const first = await startWith(vi.fn<Complete>().mockResolvedValue(askResponse));
      const second = await startWith(vi.fn<Complete>().mockResolvedValue(askResponse));
      const roomCode = await interviewOn(first);
      await vi.waitFor(
        async () => expect(await interviewerKeyCount(first, roomCode)).toBe(2),
        WAIT,
      );

      await second.runtime.store.destroy(roomCode);

      await vi.waitFor(() => expect(first.interviewers?.isRunning(roomCode)).toBe(false), WAIT);
      expect(await interviewerKeyCount(second, roomCode)).toBe(0);
      await vi.waitFor(
        () =>
          expect(first.interviewers?.footprint(roomCode)).toEqual({
            runner: false,
            lock: false,
            watch: false,
            notice: false,
          }),
        WAIT,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "rejects a message and End when Redis fails before this instance swept the room",
    async () => {
      const first = await startWith(vi.fn<Complete>().mockResolvedValue(askResponse));
      // Its first sweep comes after TTL / 3 = 10s, so it hasn't read the room yet.
      const second = await startWith(vi.fn<Complete>().mockResolvedValue(askResponse), 30_000);
      const roomCode = await interviewOn(first);
      const bob = await second.join(roomCode, "Bob");
      expect(second.interviewers?.footprint(roomCode)).toEqual({
        runner: false,
        lock: false,
        watch: false,
        notice: false,
      });

      second.setRedisReachable(false);
      try {
        // The room read fails in the auth middleware, which rejects the event before the handler.
        const messageRejected = rejectionOf(bob.client, SocketEvents.INTERVIEWER_USER_MESSAGE);
        bob.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "A hash map." });
        expect((await messageRejected).reason).toMatch(/unavailable/);

        const endRejected = rejectionOf(bob.client, SocketEvents.INTERVIEWER_END);
        bob.client.emit(SocketEvents.INTERVIEWER_END);
        expect((await endRejected).reason).toMatch(/unavailable/);
      } finally {
        second.setRedisReachable(true);
      }
    },
    TEST_TIMEOUT_MS,
  );
});

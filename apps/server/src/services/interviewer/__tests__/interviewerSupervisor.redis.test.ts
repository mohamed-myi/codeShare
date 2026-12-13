import type { InterviewerMessage, InterviewerStatePayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
} from "../../../__tests__/helpers/redisRoomStoreFixtures.js";
import {
  describeWithRedis,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../../__tests__/helpers/redisTestHelper.js";
import type { AgentConfig } from "../agentDeps.js";
import { INTERVIEWER_UNAVAILABLE } from "../outageNotices.js";
import { interviewerLeaseKey, interviewerStateKey } from "../redisInterviewerStore.js";
import { askResponse, scorecardResponse } from "./interviewerFixtures.js";
import {
  allEmitted,
  createInterviewRoom,
  holderOf,
  interviewerKeysExist,
  LEASE_TTL_MS,
  type OpenInstanceOptions,
  openInstance,
  type RedisInstance,
  storedStepOf,
} from "./redisSupervisorFixture.js";
import {
  failedRun,
  fakeAgentConfig,
  greetingsIn,
  payloadsOf,
  repliesIn,
  waitForSweeps,
} from "./supervisorHarness.js";

const START = { type: "interviewer_start" } as const;
const NOTHING_TRACKED = { runner: false, lock: false, watch: false, notice: false };

describeWithRedis("interviewer runner across 2 instances", (redis) => {
  let keyPrefix: string;
  let opened: RedisInstance[];
  let proxies: RedisProxy[];
  let failures: ProcessFailureTracker;
  let agent: AgentConfig;

  async function open(options: Partial<OpenInstanceOptions> = {}): Promise<RedisInstance> {
    const instance = await openInstance({
      url: redis.url,
      keyPrefix,
      logger: createCapturingLogger().logger,
      agent,
      ...options,
    });
    opened.push(instance);
    return instance;
  }

  async function proxy(): Promise<RedisProxy> {
    const started = await startRedisProxy(redis.url);
    proxies.push(started);
    return started;
  }

  /** A holds the room, B has sockets in it and is ready to take over. */
  async function startOnA(
    aOptions: Partial<OpenInstanceOptions> = {},
    bOptions: Partial<OpenInstanceOptions> = {},
  ) {
    const a = await open(aOptions);
    const b = await open(bOptions);
    const roomCode = await createInterviewRoom(a.roomStore);
    a.local.add(roomCode);
    await a.supervisor.send(roomCode, START);
    await vi.waitFor(() => expect(greetingsIn(a.emitted)).toHaveLength(1));
    b.local.add(roomCode);
    // After B's first sweep of the room, so B knows the interview runs before a test cuts Redis.
    await vi.waitFor(() =>
      expect(b.supervisor.footprint(roomCode)).toMatchObject({ watch: true, notice: true }),
    );
    return { a, b, roomCode };
  }

  function errorsOn(instance: RedisInstance): number {
    return payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_ERROR).length;
  }

  function errorMessages(emitted: RedisInstance["emitted"]): string[] {
    return payloadsOf<{ message: string }>(emitted, SocketEvents.INTERVIEWER_ERROR).map(
      ({ message }) => message,
    );
  }

  function noticesOn(instance: RedisInstance): number {
    return errorMessages(instance.emitted).filter((message) => message === INTERVIEWER_UNAVAILABLE)
      .length;
  }

  function messageIdsOf(instance: RedisInstance): string[] {
    return payloadsOf<InterviewerMessage>(instance.emitted, SocketEvents.INTERVIEWER_MESSAGE).map(
      (message) => message.id,
    );
  }

  /** The transcript of the last state the instance announced. */
  function transcriptOf(instance: RedisInstance): string[] {
    const states = payloadsOf<InterviewerStatePayload>(
      instance.emitted,
      SocketEvents.INTERVIEWER_STATE,
    );
    return states.at(-1)?.transcript.map((message) => message.id) ?? [];
  }

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
    opened = [];
    proxies = [];
    failures = trackProcessFailures();
    agent = fakeAgentConfig();
  });

  afterEach(async () => {
    await Promise.all(proxies.map((started) => started.restore().catch(() => undefined)));
    await Promise.all(opened.map((instance) => instance.close()));
    await Promise.all(proxies.map((started) => started.stop()));
    const cleanup = await connectTestClients(redis.url);
    await deleteKeysUnder(cleanup, keyPrefix);
    await cleanup.close();
    await failures.settle();
    failures.dispose();
    expect(failures.failures).toEqual([]);
  });

  it("runs 1 runner and greets once when both instances get start together", async () => {
    const a = await open();
    const b = await open();
    const roomCode = await createInterviewRoom(a.roomStore);
    a.local.add(roomCode);
    b.local.add(roomCode);

    await Promise.all([a.supervisor.send(roomCode, START), b.supervisor.send(roomCode, START)]);
    await vi.waitFor(() => expect(greetingsIn(allEmitted(a, b))).toHaveLength(1));
    await waitForSweeps([a, b]);

    expect(greetingsIn(allEmitted(a, b))).toHaveLength(1);
    expect(() => holderOf(roomCode, a, b)).not.toThrow();
    expect(agent.complete).not.toHaveBeenCalled();
  });

  it("takes over on its own event when it sends before its first sweep of the room", async () => {
    // No sweep runs during the test, so only B's own event can start a runner.
    const b = await open({ sweepIntervalMs: 60_000 });
    const roomCode = await createInterviewRoom(b.roomStore);
    b.local.add(roomCode);

    await b.supervisor.send(roomCode, START);

    await vi.waitFor(() => expect(greetingsIn(b.emitted)).toHaveLength(1));
    expect(b.supervisor.isRunning(roomCode)).toBe(true);
  });

  it("reacts once to a run result published by the instance that isn't running it", async () => {
    const { a, b, roomCode } = await startOnA();

    await b.supervisor.send(roomCode, { type: "execution_result", result: failedRun });

    await vi.waitFor(() => expect(repliesIn({ emitted: allEmitted(a, b) })).toHaveLength(1));
    await waitForSweeps([a, b]);
    expect(repliesIn(a)).toEqual(["execution_failed"]);
    expect(repliesIn(b)).toEqual([]);
    expect(agent.complete).toHaveBeenCalledTimes(1);
  });

  it("takes over a dropped runner after the lease expires, without a second greeting", async () => {
    const cut = await proxy();
    const { a, b, roomCode } = await startOnA({ url: cut.url });
    await a.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: "Cam",
    });
    await vi.waitFor(() => expect(repliesIn(a)).toEqual(["approach_reply"]));
    const transcript = messageIdsOf(a);

    await cut.stop();
    await vi.waitFor(() => expect(b.supervisor.isRunning(roomCode)).toBe(true), {
      timeout: LEASE_TTL_MS * 5,
    });

    await vi.waitFor(() => expect(transcriptOf(b)).toEqual(transcript));
    expect(greetingsIn(b.emitted)).toHaveLength(0);
    expect((await b.roomStore.get(roomCode))?.interviewerInterventionsUsed).toBe(1);
    await b.supervisor.send(roomCode, { type: "execution_result", result: failedRun });
    await vi.waitFor(() => expect(repliesIn(b)).toEqual(["execution_failed"]));
  });

  it("hands over at once on a graceful stop", async () => {
    const { a, b, roomCode } = await startOnA({ leaseTtlMs: 30_000 });
    const transcript = messageIdsOf(a);

    await a.supervisor.close();

    // Well before the 30s lease could expire.
    await vi.waitFor(() => expect(b.supervisor.isRunning(roomCode)).toBe(true));
    await vi.waitFor(() => expect(transcriptOf(b)).toEqual(transcript));
    expect(greetingsIn(b.emitted)).toHaveLength(0);
  });

  it("drops what a runner says after it lost the lease", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    agent = fakeAgentConfig({ complete });
    // A never renews, and its lease lasts until the test ends it.
    const { a, b, roomCode } = await startOnA({ leaseTtlMs: 30_000, renewIntervalMs: 60_000 });
    await a.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: "Cam",
    });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    // Like a process paused past its lease.
    await b.clients.command.pExpire(interviewerLeaseKey(keyPrefix, roomCode), 1);

    await vi.waitFor(() => expect(b.supervisor.isRunning(roomCode)).toBe(true), {
      timeout: LEASE_TTL_MS * 5,
    });
    await vi.waitFor(() => expect(transcriptOf(b).length).toBeGreaterThan(0));
    const emittedByA = a.emitted.length;
    const stored = await b.clients.command.get(interviewerStateKey(keyPrefix, roomCode));
    resolveAll(askResponse);

    // A stopped, so whatever it says next is already decided.
    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    expect(a.emitted.length).toBe(emittedByA);
    expect(repliesIn({ emitted: allEmitted(a, b) })).toEqual([]);
    expect(await b.clients.command.get(interviewerStateKey(keyPrefix, roomCode))).toBe(stored);
  });

  it("ends the interview from the other instance with 1 scorecard", async () => {
    agent = fakeAgentConfig({ complete: vi.fn().mockResolvedValue(scorecardResponse) });
    const { a, b, roomCode } = await startOnA();

    await b.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await waitForSweeps([a, b]);
    expect(payloadsOf(allEmitted(a, b), SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(agent.complete).toHaveBeenCalledTimes(1);
    expect(b.supervisor.isRunning(roomCode)).toBe(false);
    // The state stays for the next session's transcript; the lease is free.
    expect(await a.clients.command.exists(interviewerLeaseKey(keyPrefix, roomCode))).toBe(0);
    expect(await storedStepOf(a, keyPrefix, roomCode)).toBe("announced");
  });

  it("deletes the state and lease when the room is destroyed on the other instance", async () => {
    const { a, b, roomCode } = await startOnA();
    await vi.waitFor(async () =>
      expect(await interviewerKeysExist(a.clients, keyPrefix, roomCode)).toBe(2),
    );

    // What each instance's room-destroy listeners run once its sockets are gone.
    await b.roomStore.destroy(roomCode);
    b.local.delete(roomCode);
    await b.supervisor.destroyInterviewer(roomCode);
    a.local.delete(roomCode);
    await a.supervisor.forgetRoom(roomCode);

    for (const instance of [a, b]) {
      await vi.waitFor(() =>
        expect(instance.supervisor.footprint(roomCode)).toEqual(NOTHING_TRACKED),
      );
    }
    expect(await interviewerKeysExist(a.clients, keyPrefix, roomCode)).toBe(0);
  });

  it("turns the interviewer off with an error when the stored state is invalid", async () => {
    const a = await open();
    const roomCode = await createInterviewRoom(a.roomStore);
    a.local.add(roomCode);
    await a.clients.command.set(interviewerStateKey(keyPrefix, roomCode), "{not json");

    await a.supervisor.send(roomCode, START);

    await vi.waitFor(() =>
      expect(payloadsOf(a.emitted, SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1),
    );
    expect((await a.roomStore.get(roomCode))?.interviewerEnabled).toBe(false);
    expect(await interviewerKeysExist(a.clients, keyPrefix, roomCode)).toBe(0);
    expect(a.supervisor.isRunning(roomCode)).toBe(false);
  });

  it("pauses during a Redis outage, tells each instance's sockets once and resumes", async () => {
    const shared = await proxy();
    const { a, b, roomCode } = await startOnA({ url: shared.url }, { url: shared.url });
    await a.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: "Cam",
    });
    await vi.waitFor(() => expect(repliesIn(a)).toEqual(["approach_reply"]));
    const transcript = messageIdsOf(a);

    await shared.stop();
    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await vi.waitFor(() => expect([errorsOn(a), errorsOn(b)]).toEqual([1, 1]), {
      timeout: 5_000,
    });
    await waitForSweeps([a, b], { count: 3, timeoutMs: 8_000 });
    expect([errorsOn(a), errorsOn(b)]).toEqual([1, 1]);
    await shared.restore();

    await vi.waitFor(() => expect(() => holderOf(roomCode, a, b)).not.toThrow(), {
      timeout: 8_000,
    });
    const holder = holderOf(roomCode, a, b);
    await vi.waitFor(() => expect(transcriptOf(holder)).toEqual(transcript));
    expect([errorsOn(a), errorsOn(b)]).toEqual([1, 1]);
    expect(greetingsIn(allEmitted(a, b))).toHaveLength(1);
    expect(agent.complete).toHaveBeenCalledTimes(1);
    expect((await holder.roomStore.get(roomCode))?.interviewerInterventionsUsed).toBe(1);
  });

  it("tells a room it hasn't swept about an outage once, then ends the scorecard after it", async () => {
    const { complete } = createDeferredCompletion();
    agent = fakeAgentConfig({ complete });
    const shared = await proxy();
    const a = await open({ url: shared.url });
    const b = await open({ url: shared.url });
    const roomCode = await createInterviewRoom(a.roomStore);
    a.local.add(roomCode);
    await a.supervisor.send(roomCode, START);
    await vi.waitFor(() => expect(greetingsIn(a.emitted)).toHaveLength(1));
    await a.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    // A user joins on B after the cut, so B never read the room while Redis was up.
    await shared.stop();
    b.local.add(roomCode);

    await vi.waitFor(() => expect([noticesOn(a), noticesOn(b)]).toEqual([1, 1]));
    await waitForSweeps([a, b], { count: 3 });
    expect([noticesOn(a), noticesOn(b)]).toEqual([1, 1]);
    await shared.restore();

    const isScorecardFailure = (message: string) => message.startsWith("Scorecard generation");
    await vi.waitFor(
      () => expect(errorMessages(allEmitted(a, b)).filter(isScorecardFailure)).toHaveLength(1),
      { timeout: 3_000 },
    );
    // Through the runner that reported it; the other instance may still be reconnecting.
    const holder = holderOf(roomCode, a, b);
    expect((await holder.roomStore.get(roomCode))?.pendingScorecard()).toBeNull();
    expect(payloadsOf(allEmitted(a, b), SocketEvents.SCORECARD_READY)).toEqual([]);
  });

  it("sends a scorecard whose save landed after its deadline, once", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    agent = fakeAgentConfig({ complete });
    const stall = await proxy();
    const { a, b, roomCode } = await startOnA({ url: stall.url });
    await a.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    // Commands still reach Redis but replies are held, so A's save lands unconfirmed.
    stall.pause();
    resolveAll(scorecardResponse);

    await vi.waitFor(
      async () => expect((await b.roomStore.get(roomCode))?.interviewerSessionId).toBeNull(),
      { timeout: 5_000 },
    );
    stall.resume();
    expect(payloadsOf(b.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(payloadsOf(a.emitted, SocketEvents.SCORECARD_READY)).toEqual([]);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("tells the room the scorecard failed when its runner drops mid-scorecard", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    agent = fakeAgentConfig({ complete });
    const cut = await proxy();
    const { a, b, roomCode } = await startOnA({ url: cut.url });
    await a.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    await cut.stop();
    await vi.waitFor(() => expect(errorsOn(b)).toBe(1), { timeout: LEASE_TTL_MS * 5 });
    resolveAll(scorecardResponse);
    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false), {
      timeout: 5_000,
    });

    expect(payloadsOf(allEmitted(a, b), SocketEvents.SCORECARD_READY)).toEqual([]);
    const [failure] = payloadsOf<{ message: string }>(b.emitted, SocketEvents.INTERVIEWER_ERROR);
    expect(failure?.message).toContain("Scorecard");
    expect(b.supervisor.isRunning(roomCode)).toBe(true);
  });
});

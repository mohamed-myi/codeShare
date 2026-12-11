import { setTimeout as sleep } from "node:timers/promises";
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
import { interviewerStateKey } from "../redisInterviewerStore.js";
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
} from "./redisSupervisorFixture.js";
import {
  failedRun,
  fakeAgentConfig,
  greetingsIn,
  payloadsOf,
  repliesIn,
} from "./supervisorHarness.js";

const START = { type: "interviewer_start" } as const;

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
    return { a, b, roomCode };
  }

  function errorsOn(instance: RedisInstance): number {
    return payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_ERROR).length;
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
    await sleep(300);

    expect(greetingsIn(allEmitted(a, b))).toHaveLength(1);
    expect(() => holderOf(roomCode, a, b)).not.toThrow();
    expect(agent.complete).not.toHaveBeenCalled();
  });

  it("reacts once to a run result published by the instance that isn't running it", async () => {
    const { a, b, roomCode } = await startOnA();

    await b.supervisor.send(roomCode, { type: "execution_result", result: failedRun });

    await vi.waitFor(() => expect(repliesIn({ emitted: allEmitted(a, b) })).toHaveLength(1));
    await sleep(200);
    expect(repliesIn(a)).toEqual(["execution_failed"]);
    expect(repliesIn(b)).toEqual([]);
    expect(agent.complete).toHaveBeenCalledTimes(1);
  });

  it("takes over a dropped runner after the lease expires, without a second greeting", async () => {
    const cut = await proxy();
    const { a, b, roomCode } = await startOnA({ url: cut.url });
    await a.supervisor.send(roomCode, { type: "interviewer_user_message", text: "Hash map." });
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

    const startedAt = Date.now();
    await a.supervisor.close();

    await vi.waitFor(() => expect(b.supervisor.isRunning(roomCode)).toBe(true));
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    await vi.waitFor(() => expect(transcriptOf(b)).toEqual(transcript));
    expect(greetingsIn(b.emitted)).toHaveLength(0);
  });

  it("drops what a runner says after it lost the lease", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    agent = fakeAgentConfig({ complete });
    // A never renews, like a process paused longer than the lease.
    const { a, b, roomCode } = await startOnA({ renewIntervalMs: 60_000 });
    await a.supervisor.send(roomCode, { type: "interviewer_user_message", text: "Hash map." });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    await vi.waitFor(() => expect(b.supervisor.isRunning(roomCode)).toBe(true), {
      timeout: LEASE_TTL_MS * 5,
    });
    await vi.waitFor(() => expect(transcriptOf(b).length).toBeGreaterThan(0));
    const emittedByA = a.emitted.length;
    const stored = await b.clients.command.get(interviewerStateKey(keyPrefix, roomCode));
    resolveAll(askResponse);

    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await sleep(200);
    expect(a.emitted.length).toBe(emittedByA);
    expect(repliesIn({ emitted: allEmitted(a, b) })).toEqual([]);
    expect(await b.clients.command.get(interviewerStateKey(keyPrefix, roomCode))).toBe(stored);
  });

  it("ends the interview from the other instance with 1 scorecard", async () => {
    agent = fakeAgentConfig({ complete: vi.fn().mockResolvedValue(scorecardResponse) });
    const { a, b, roomCode } = await startOnA();

    await b.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await sleep(300);
    expect(payloadsOf(allEmitted(a, b), SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(agent.complete).toHaveBeenCalledTimes(1);
    expect(b.supervisor.isRunning(roomCode)).toBe(false);
    expect(await interviewerKeysExist(a.clients, keyPrefix, roomCode)).toBe(0);
  });

  it("deletes the state and lease when the room is destroyed", async () => {
    const { a, b, roomCode } = await startOnA();
    await vi.waitFor(async () =>
      expect(await interviewerKeysExist(a.clients, keyPrefix, roomCode)).toBe(2),
    );

    await b.roomStore.destroy(roomCode);
    await b.supervisor.destroyInterviewer(roomCode);

    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await sleep(200);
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
    await a.supervisor.send(roomCode, { type: "interviewer_user_message", text: "Hash map." });
    await vi.waitFor(() => expect(repliesIn(a)).toEqual(["approach_reply"]));
    const transcript = messageIdsOf(a);

    await shared.stop();
    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    await sleep(LEASE_TTL_MS * 2);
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
});

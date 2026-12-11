import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  nextEvent,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../redis/clients.js";
import { RedisDeadlineError } from "../../redis/deadline.js";
import { deadlinesKey, encodeDeadlineMember } from "../deadlineMember.js";
import type { RedisDeadlineScheduler } from "../redisDeadlineScheduler.js";
import { dueNow, ROOM, recordDeadlines, waitForValue } from "./deadlineTestHelpers.js";
import {
  connectTestClients,
  deleteKeys,
  pendingDeadlines,
  schedulerOnClients,
} from "./redisDeadlineTestHelpers.js";

describeWithRedis("RedisDeadlineScheduler when Redis fails", (redis) => {
  const DEADLINE_MS = 300;
  const VISIBILITY_MS = 600;
  let proxy: RedisProxy;
  let clients: RedisClients;
  let inspector: RedisClients;
  let scheduler: RedisDeadlineScheduler;
  let keyPrefix: string;
  let logs: CapturedLogs;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    logs = createCapturingLogger();
    unhandled = trackProcessFailures();
    keyPrefix = redis.uniqueKeyPrefix();
    proxy = await startRedisProxy(redis.url);
    clients = await connectTestClients(proxy.url, logs.logger, DEADLINE_MS);
    inspector = await connectTestClients(redis.url, logs.logger);
    scheduler = schedulerOnClients({
      clients,
      keyPrefix,
      logger: logs.logger,
      overrides: { visibilityTimeoutMs: VISIBILITY_MS },
    });
  });

  afterEach(async () => {
    proxy.resume();
    await scheduler.stop();
    await clients.close();
    await deleteKeys(inspector, keyPrefix);
    await inspector.close();
    await proxy.stop();
    unhandled.dispose();
  });

  const pending = () => pendingDeadlines(inspector, keyPrefix);
  const scoreOfUser1 = () =>
    inspector.command.zScore(deadlinesKey(keyPrefix), encodeDeadlineMember(dueNow("user-1")));

  async function expectNoUnhandledFailures(): Promise<void> {
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  }

  function waitForPollFailures(count: number): Promise<void> {
    return vi.waitFor(
      () => expect(logs.byEvent("deadline_poll_failed").length).toBeGreaterThanOrEqual(count),
      { timeout: 5_000, interval: 10 },
    );
  }

  it("rejects schedule, cancel and cancelRoom at the command deadline when Redis stops answering", async () => {
    proxy.pause();
    const calls = [
      () => scheduler.schedule(dueNow("user-1")),
      () => scheduler.cancel({ kind: "grace_expiry", roomCode: ROOM, subject: "user-1" }),
      () => scheduler.cancelRoom(ROOM),
    ];

    for (const call of calls) {
      const started = Date.now();
      await expect(call()).rejects.toBeInstanceOf(RedisDeadlineError);
      expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);
    }
    await expectNoUnhandledFailures();
  });

  it("keeps polling while Redis doesn't answer, then fires due deadlines after it recovers", async () => {
    await scheduler.schedule(dueNow("user-1"));
    proxy.pause();
    const recorder = recordDeadlines();

    scheduler.start(recorder.handler);
    await waitForPollFailures(2);
    expect(recorder.calls).toEqual([]);
    expect(logs.byEvent("deadline_poll_failed")[0]).toEqual(
      expect.objectContaining({ level: 40, error_name: "RedisDeadlineError" }),
    );
    proxy.resume();

    await recorder.waitForCalls("user-1");
    await waitForValue(pending, 0);
    await expectNoUnhandledFailures();
  });

  it("fires a deadline whose claim reply was lost after the visibility timeout", async () => {
    await scheduler.schedule(dueNow("user-1"));
    const scheduledScore = (await scoreOfUser1()) ?? 0;
    proxy.pause();
    let firedAt = 0;
    const recorder = recordDeadlines(async () => {
      firedAt = Date.now();
    });

    scheduler.start(recorder.handler);
    await waitForPollFailures(1);
    // The claim ran on Redis even though its reply never arrived.
    const claimedUntil = (await scoreOfUser1()) ?? 0;
    expect(claimedUntil).toBeGreaterThanOrEqual(scheduledScore + VISIBILITY_MS);
    proxy.resume();

    await recorder.waitForCalls("user-1");
    expect(firedAt).toBeGreaterThanOrEqual(Math.floor(claimedUntil) - 100);
    await waitForValue(pending, 0);
    await expectNoUnhandledFailures();
  });

  it("fires a deadline again when removing it after its handler fails", async () => {
    // A paused proxy still delivers the removal, so cut the connection instead.
    const recorder = recordDeadlines(async (_deadline, attempt) => {
      if (attempt !== 1) return;
      const lost = nextEvent(clients.command, "error");
      await proxy.stop();
      await lost;
    });
    await scheduler.schedule(dueNow("user-1"));

    scheduler.start(recorder.handler);
    await vi.waitFor(() => expect(logs.byEvent("deadline_complete_failed")).toHaveLength(1), {
      timeout: 5_000,
      interval: 10,
    });
    const ready = nextEvent(clients.command, "ready");
    await proxy.restore();
    await ready;

    await recorder.waitForCalls("user-1", 2);
    await waitForValue(pending, 0);
    await expectNoUnhandledFailures();
  });
});

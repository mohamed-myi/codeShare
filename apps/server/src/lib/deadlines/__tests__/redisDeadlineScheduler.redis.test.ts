import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  type ProcessFailureTracker,
  trackProcessFailures,
} from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../redis/clients.js";
import type { Deadline, DeadlineHandler } from "../deadline.js";
import { deadlinesKey, encodeDeadlineMember, roomDeadlinesKey } from "../deadlineMember.js";
import type {
  RedisDeadlineScheduler,
  RedisDeadlineSchedulerOptions,
} from "../redisDeadlineScheduler.js";
import { registerDeadlineSchedulerContract } from "./deadlineSchedulerContract.js";
import {
  deferred,
  dueIn,
  dueNow,
  OTHER_ROOM,
  recordDeadlines,
  sleep,
  waitForValue,
} from "./deadlineTestHelpers.js";
import {
  connectTestClients,
  deleteKeys,
  makeRedisContractHarness,
  pendingDeadlines,
  schedulerOnClients,
} from "./redisDeadlineTestHelpers.js";

describeWithRedis("RedisDeadlineScheduler", (redis) => {
  registerDeadlineSchedulerContract("redis", {
    makeHarness: () => makeRedisContractHarness(redis.url, redis.uniqueKeyPrefix()),
  });

  describe("on shared Redis", () => {
    let keyPrefix: string;
    let logs: CapturedLogs;
    let inspector: RedisClients;
    let unhandled: ProcessFailureTracker;
    const opened: Array<{ clients: RedisClients; scheduler: RedisDeadlineScheduler }> = [];

    beforeEach(async () => {
      keyPrefix = redis.uniqueKeyPrefix();
      logs = createCapturingLogger();
      unhandled = trackProcessFailures();
      inspector = await connectTestClients(redis.url, logs.logger);
    });

    afterEach(async () => {
      for (const { clients, scheduler } of opened.splice(0)) {
        await scheduler.stop();
        await clients.close();
      }
      await deleteKeys(inspector, keyPrefix);
      await inspector.close();
      await unhandled.settle();
      unhandled.dispose();
      expect(unhandled.failures).toEqual([]);
    });

    /** A scheduler on its own connections, like a separate server instance. */
    async function instance(
      overrides: Partial<RedisDeadlineSchedulerOptions> = {},
    ): Promise<RedisDeadlineScheduler> {
      const clients = await connectTestClients(redis.url, logs.logger);
      const scheduler = schedulerOnClients({ clients, keyPrefix, logger: logs.logger, overrides });
      opened.push({ clients, scheduler });
      return scheduler;
    }

    const pending = () => pendingDeadlines(inspector, keyPrefix);
    const scoreOf = (deadline: Deadline) =>
      inspector.command.zScore(deadlinesKey(keyPrefix), encodeDeadlineMember(deadline));

    it("two instances handle each of 50 due deadlines exactly once", async () => {
      const options = { batchSize: 5, maxConcurrentHandlers: 8, visibilityTimeoutMs: 5_000 };
      const first = await instance(options);
      const second = await instance(options);
      const handled: string[] = [];
      const handler: DeadlineHandler = async (deadline) => {
        handled.push(deadline.subject);
        await sleep(1);
      };
      for (let index = 0; index < 50; index += 1) {
        await first.schedule(dueNow(`user-${index}`));
      }

      first.start(handler);
      second.start(handler);

      await waitForValue(pending, 0);
      await sleep(60);
      expect(handled).toHaveLength(50);
      expect(new Set(handled).size).toBe(50);
    });

    it("a deadline taken by an instance that dies fires on another after the visibility timeout", async () => {
      const VISIBILITY_MS = 300;
      const crashed = await instance({ visibilityTimeoutMs: VISIBILITY_MS, stopTimeoutMs: 10 });
      const survivor = await instance({ visibilityTimeoutMs: VISIBILITY_MS });
      let takenAt = 0;
      crashed.start(() => {
        takenAt = Date.now();
        // Stops polling and never completes, like a process that died mid-handler.
        void crashed.stop();
        return new Promise<void>(() => undefined);
      });
      await crashed.schedule(dueNow("user-1"));
      await vi.waitFor(() => expect(takenAt).toBeGreaterThan(0));

      const recorder = recordDeadlines();
      survivor.start(recorder.handler);

      await recorder.waitForCalls("user-1");
      expect(Date.now() - takenAt).toBeGreaterThanOrEqual(VISIBILITY_MS - 50);
      await waitForValue(pending, 0);
    });

    it("keeps a deadline re-scheduled to later while its handler runs", async () => {
      const scheduler = await instance({ visibilityTimeoutMs: 5_000 });
      const gate = deferred();
      const recorder = recordDeadlines(() => gate.promise);
      await scheduler.schedule(dueNow("user-1"));
      scheduler.start(recorder.handler);
      await recorder.waitForCalls("user-1");

      await scheduler.schedule(dueIn(60_000, "user-1"));
      gate.resolve();
      await scheduler.stop();

      expect(await scoreOf(dueNow("user-1"))).toBeGreaterThan(Date.now() + 50_000);
      expect(recorder.callsFor("user-1")).toHaveLength(1);
    });

    it("fires again a deadline re-scheduled to now while its handler runs", async () => {
      const scheduler = await instance({ visibilityTimeoutMs: 5_000 });
      const gate = deferred();
      const recorder = recordDeadlines((_deadline, attempt) =>
        attempt === 1 ? gate.promise : Promise.resolve(),
      );
      await scheduler.schedule(dueNow("user-1"));
      scheduler.start(recorder.handler);
      await recorder.waitForCalls("user-1");

      await scheduler.schedule(dueNow("user-1"));
      gate.resolve();

      await recorder.waitForCalls("user-1", 2);
      await waitForValue(pending, 0);
    });

    it("drops malformed members and logs them without their content", async () => {
      const badScoreMember = encodeDeadlineMember(dueNow("user-2", OTHER_ROOM));
      await inspector.command.zAdd(deadlinesKey(keyPrefix), [
        { score: 0, value: "not-json" },
        { score: 0, value: '["grace_expiry","ABC-XYZ","user-1"]' },
        { score: 0, value: '["lunch","abc-xyz","user-1"]' },
        { score: -Infinity, value: badScoreMember },
      ]);
      await inspector.command.sAdd(roomDeadlinesKey(keyPrefix, OTHER_ROOM), badScoreMember);
      const scheduler = await instance();
      const recorder = recordDeadlines();
      await scheduler.schedule(dueNow("sentinel"));

      scheduler.start(recorder.handler);

      await recorder.waitForCalls("sentinel");
      await waitForValue(pending, 0);
      expect(recorder.calls.map((call) => call.subject)).toEqual(["sentinel"]);
      expect(await inspector.command.exists(roomDeadlinesKey(keyPrefix, OTHER_ROOM))).toBe(0);
      const dropped = logs.byEvent("deadline_member_malformed");
      expect(dropped.map((entry) => entry.reason).sort()).toEqual([
        "invalid_json",
        "invalid_score",
        "invalid_shape",
        "not_canonical",
      ]);
      expect(dropped.find((entry) => entry.reason === "invalid_json")).toEqual(
        expect.objectContaining({ level: 40, member_bytes: "not-json".length }),
      );
      expect(logs.text()).not.toContain("ABC-XYZ");
    });

    it("counts the due time on the Redis clock, so a skewed instance clock doesn't move it", async () => {
      const HOUR_MS = 3_600_000;
      const skewedNow = () => Date.now() + HOUR_MS;
      const scheduler = await instance({ clock: skewedNow });
      const later = { ...dueNow("later"), dueAt: skewedNow() + 60_000 };
      await scheduler.schedule(later);
      const recorder = recordDeadlines();

      scheduler.start(recorder.handler);
      await scheduler.schedule({ ...dueNow("user-1"), dueAt: skewedNow() });

      await recorder.waitForCalls("user-1");
      const score = await scoreOf(later);
      expect(score).toBeGreaterThan(Date.now() + 50_000);
      expect(score).toBeLessThan(Date.now() + 70_000);
    });
  });
});

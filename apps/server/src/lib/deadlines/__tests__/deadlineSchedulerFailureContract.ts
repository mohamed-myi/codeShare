import { expect, it } from "vitest";
import { trackProcessFailures } from "../../../__tests__/helpers/redisTestHelper.js";
import type { DeadlineHandler } from "../deadline.js";
import {
  CONTRACT_HANDLER_TIMEOUT_MS,
  CONTRACT_MAX_CONCURRENT_HANDLERS,
  type HarnessRef,
} from "./deadlineSchedulerHarness.js";
import { deferred, dueNow, recordDeadlines, sleep, waitForValue } from "./deadlineTestHelpers.js";

/** Contract tests for handlers that reject, throw or run too long. */
export function registerFailureTests(current: HarnessRef): void {
  it("retries a handler that rejects, with the original due time", async () => {
    const recorder = recordDeadlines(async (_deadline, attempt) => {
      if (attempt === 1) throw new Error("handler failed");
    });
    await current().scheduler.schedule(dueNow("user-1"));
    current().scheduler.start(recorder.handler);

    await recorder.waitForCalls("user-1", 2);
    await waitForValue(current().pendingCount, 0);
    const [first, second] = recorder.callsFor("user-1");
    expect(recorder.callsFor("user-1")).toHaveLength(2);
    expect(second?.dueAt).toBe(first?.dueAt);
    expect(current().logs.byEvent("deadline_handler_failed")).toEqual([
      expect.objectContaining({ level: 40, deadline_kind: "grace_expiry", attempts: 1 }),
    ]);
  });

  it("frees the slot of a handler that never settles, so other deadlines still fire", async () => {
    const { scheduler, logs } = current();
    const recorder = recordDeadlines((deadline) =>
      deadline.subject.startsWith("stuck") ? new Promise<void>(() => undefined) : Promise.resolve(),
    );
    for (let index = 0; index < CONTRACT_MAX_CONCURRENT_HANDLERS; index += 1) {
      await scheduler.schedule(dueNow(`stuck-${index}`));
    }
    scheduler.start(recorder.handler);
    await recorder.waitForTotal(CONTRACT_MAX_CONCURRENT_HANDLERS);
    const startedAt = Date.now();

    await scheduler.schedule(dueNow("user-1"));

    await recorder.waitForCalls("user-1");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(CONTRACT_HANDLER_TIMEOUT_MS - 50);
    const timedOut = logs.byEvent("deadline_handler_timed_out");
    expect(timedOut.length).toBeGreaterThanOrEqual(1);
    expect(timedOut[0]).toEqual(
      expect.objectContaining({
        level: 50,
        deadline_kind: "grace_expiry",
        room_code_hash: expect.any(String),
      }),
    );
    expect(timedOut[0]).not.toHaveProperty("room_code");
  });

  it("retries a handler that throws before returning a promise", async () => {
    const recorder = recordDeadlines();
    const handler: DeadlineHandler = (deadline) => {
      if (recorder.calls.length === 0) {
        recorder.calls.push(deadline);
        throw new Error("handler threw");
      }
      return recorder.handler(deadline);
    };
    await current().scheduler.schedule(dueNow("user-1"));
    current().scheduler.start(handler);

    await recorder.waitForCalls("user-1", 2);
    await waitForValue(current().pendingCount, 0);
  });

  it("counts attempts from 1 again after a re-schedule", async () => {
    const { scheduler, logs } = current();
    const recorder = recordDeadlines(async (_deadline, attempt) => {
      if (attempt === 2) {
        await scheduler.schedule(dueNow("user-1"));
        return;
      }
      if (attempt <= 3) throw new Error("handler failed");
    });
    await scheduler.schedule(dueNow("user-1"));
    scheduler.start(recorder.handler);

    await recorder.waitForCalls("user-1", 4);
    await waitForValue(current().pendingCount, 0);
    const attempts = logs.byEvent("deadline_handler_failed").map((entry) => entry.attempts);
    expect(attempts).toEqual([1, 1]);
  });

  it("keeps a deadline whose handler rejects after its timeout, without an unhandled rejection", async () => {
    const failures = trackProcessFailures();
    try {
      const rejected = deferred();
      const recorder = recordDeadlines(async (_deadline, attempt) => {
        if (attempt > 1) return new Promise<void>(() => undefined);
        await sleep(CONTRACT_HANDLER_TIMEOUT_MS + 100);
        rejected.resolve();
        throw new Error("late failure");
      });
      await current().scheduler.schedule(dueNow("user-1"));
      current().scheduler.start(recorder.handler);

      await rejected.promise;
      await failures.settle();

      expect(await current().pendingCount()).toBe(1);
      expect(failures.failures).toEqual([]);
    } finally {
      failures.dispose();
    }
  });
}

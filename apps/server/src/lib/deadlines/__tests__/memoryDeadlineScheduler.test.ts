import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { MemoryDeadlineScheduler } from "../memoryDeadlineScheduler.js";
import { registerDeadlineSchedulerContract } from "./deadlineSchedulerContract.js";
import {
  CONTRACT_HANDLER_TIMEOUT_MS,
  CONTRACT_MAX_CONCURRENT_HANDLERS,
} from "./deadlineSchedulerHarness.js";
import { deferred, dueIn, dueNow, recordDeadlines } from "./deadlineTestHelpers.js";

registerDeadlineSchedulerContract("memory", {
  makeHarness: async () => {
    const logs = createCapturingLogger();
    const scheduler = new MemoryDeadlineScheduler({
      logger: logs.logger,
      maxConcurrentHandlers: CONTRACT_MAX_CONCURRENT_HANDLERS,
      handlerTimeoutMs: CONTRACT_HANDLER_TIMEOUT_MS,
      retry: { baseDelayMs: 10 },
    });
    return {
      scheduler,
      logs,
      pendingCount: async () => scheduler.pendingCount(),
      close: async () => undefined,
    };
  },
});

describe("MemoryDeadlineScheduler with fake timers", () => {
  const BASE_DELAY_MS = 1_000;
  const MAX_DELAY_MS = 4_000;
  const HANDLER_TIMEOUT_MS = 10_000;
  let logs: ReturnType<typeof createCapturingLogger>;
  let scheduler: MemoryDeadlineScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    logs = createCapturingLogger();
    scheduler = new MemoryDeadlineScheduler({
      logger: logs.logger,
      stopTimeoutMs: 5_000,
      handlerTimeoutMs: HANDLER_TIMEOUT_MS,
      retry: { baseDelayMs: BASE_DELAY_MS, maxDelayMs: MAX_DELAY_MS, failuresBeforeError: 3 },
    });
  });

  afterEach(async () => {
    const stopping = scheduler.stop();
    await vi.runAllTimersAsync();
    await stopping;
    vi.useRealTimers();
  });

  it("fires at the due time and not before", async () => {
    const recorder = recordDeadlines();
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueIn(10_000, "user-1"));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(recorder.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorder.callsFor("user-1")).toHaveLength(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("uses the injected clock for the delay", async () => {
    const clockScheduler = new MemoryDeadlineScheduler({
      logger: logs.logger,
      clock: () => 5_000,
    });
    const recorder = recordDeadlines();
    clockScheduler.start(recorder.handler);
    await clockScheduler.schedule({ ...dueNow("user-1"), dueAt: 7_000 });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(recorder.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorder.calls).toHaveLength(1);
    await clockScheduler.stop();
  });

  it("fires deadlines that came due before start once start is called", async () => {
    const recorder = recordDeadlines();
    await scheduler.schedule(dueIn(1_000, "user-1"));
    await vi.advanceTimersByTimeAsync(5_000);

    scheduler.start(recorder.handler);
    await vi.advanceTimersByTimeAsync(0);

    expect(recorder.callsFor("user-1")).toHaveLength(1);
  });

  it("doesn't fire early when the delay is longer than a Node timer allows", async () => {
    const recorder = recordDeadlines();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1_000;
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueIn(thirtyDaysMs, "user-1"));

    await vi.advanceTimersByTimeAsync(thirtyDaysMs - 1);
    expect(recorder.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorder.calls).toHaveLength(1);
  });

  it("keeps retrying with capped backoff and logs errors after repeated failures", async () => {
    const recorder = recordDeadlines(async () => {
      throw new Error("handler failed");
    });
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueNow("user-1"));

    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(BASE_DELAY_MS);
    expect(recorder.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * BASE_DELAY_MS - 1);
    expect(recorder.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorder.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(MAX_DELAY_MS);
    expect(recorder.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(MAX_DELAY_MS - 1);
    expect(recorder.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorder.calls).toHaveLength(5);

    expect(scheduler.pendingCount()).toBe(1);
    const failures = logs.byEvent("deadline_handler_failed");
    expect(failures.map((entry) => [entry.attempts, entry.level])).toEqual([
      [1, 40],
      [2, 40],
      [3, 50],
      [4, 50],
      [5, 50],
    ]);
    expect(failures[3]).toEqual(expect.objectContaining({ retry_in_ms: MAX_DELAY_MS }));
  });

  it("times out a handler that never settles and retries it", async () => {
    const recorder = recordDeadlines(() => new Promise<void>(() => undefined));
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueNow("user-1"));

    await vi.advanceTimersByTimeAsync(HANDLER_TIMEOUT_MS - 1);
    expect(logs.byEvent("deadline_handler_timed_out")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(logs.byEvent("deadline_handler_timed_out")).toEqual([
      expect.objectContaining({ level: 50, deadline_kind: "grace_expiry", attempts: 1 }),
    ]);
    await vi.advanceTimersByTimeAsync(BASE_DELAY_MS);

    expect(recorder.calls).toHaveLength(2);
  });

  it("keeps a deadline re-scheduled while its handler runs", async () => {
    const gate = deferred();
    const recorder = recordDeadlines((_deadline, attempt) =>
      attempt === 1 ? gate.promise : Promise.resolve(),
    );
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueNow("user-1"));
    await vi.advanceTimersByTimeAsync(0);

    await scheduler.schedule(dueIn(5_000, "user-1"));
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.pendingCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(recorder.callsFor("user-1")).toHaveLength(2);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("doesn't retry a deadline cancelled while its failing handler runs", async () => {
    const gate = deferred();
    const recorder = recordDeadlines(async () => {
      await gate.promise;
      throw new Error("handler failed");
    });
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueNow("user-1"));
    await vi.advanceTimersByTimeAsync(0);

    await scheduler.cancelRoom(dueNow("user-1").roomCode);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(recorder.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer after stop", async () => {
    const gate = deferred();
    const recorder = recordDeadlines(async (deadline) => {
      if (deadline.subject === "running") await gate.promise;
      if (deadline.subject === "failing") throw new Error("handler failed");
    });
    scheduler.start(recorder.handler);
    await scheduler.schedule(dueNow("running"));
    await scheduler.schedule(dueNow("failing"));
    await scheduler.schedule(dueIn(60_000, "future"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    const stopping = scheduler.stop();
    gate.resolve();
    await stopping;

    expect(vi.getTimerCount()).toBe(0);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("stop gives up on a handler that never settles after the bound and logs it", async () => {
    scheduler.start(() => new Promise<void>(() => undefined));
    await scheduler.schedule(dueNow("user-1"));
    await vi.advanceTimersByTimeAsync(0);

    let isStopped = false;
    const stopping = scheduler.stop().then(() => {
      isStopped = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(isStopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;

    expect(logs.byEvent("deadline_scheduler_stop_timed_out")).toEqual([
      expect.objectContaining({ in_flight_handlers: 1 }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

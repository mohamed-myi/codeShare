import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { MemoryDeadlineScheduler } from "../memoryDeadlineScheduler.js";
import {
  CONTRACT_MAX_CONCURRENT_HANDLERS,
  registerDeadlineSchedulerContract,
} from "./deadlineSchedulerContract.js";
import { deferred, dueIn, dueNow, recordDeadlines } from "./deadlineTestHelpers.js";

registerDeadlineSchedulerContract("memory", {
  makeHarness: async () => {
    const scheduler = new MemoryDeadlineScheduler({
      logger: createCapturingLogger().logger,
      maxConcurrentHandlers: CONTRACT_MAX_CONCURRENT_HANDLERS,
      retry: { baseDelayMs: 10 },
    });
    return {
      scheduler,
      pendingCount: async () => scheduler.pendingCount(),
      close: async () => undefined,
    };
  },
});

describe("MemoryDeadlineScheduler with fake timers", () => {
  const BASE_DELAY_MS = 1_000;
  let logs: ReturnType<typeof createCapturingLogger>;
  let scheduler: MemoryDeadlineScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    logs = createCapturingLogger();
    scheduler = new MemoryDeadlineScheduler({
      logger: logs.logger,
      stopTimeoutMs: 5_000,
      retry: { maxAttempts: 3, baseDelayMs: BASE_DELAY_MS, maxDelayMs: 60_000 },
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

  it("retries with growing backoff, then drops the deadline with an error log", async () => {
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

    await vi.advanceTimersByTimeAsync(60_000);
    expect(recorder.calls).toHaveLength(3);
    expect(scheduler.pendingCount()).toBe(0);
    expect(logs.byEvent("deadline_handler_failed")).toHaveLength(2);
    expect(logs.byEvent("deadline_dropped")).toEqual([
      expect.objectContaining({ level: 50, deadline_kind: "grace_expiry", attempts: 3 }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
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

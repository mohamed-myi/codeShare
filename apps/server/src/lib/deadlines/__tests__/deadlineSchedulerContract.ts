import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CapturedLogs } from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  type DeadlineHandler,
  type DeadlineKey,
  type DeadlineScheduler,
  DeadlineSchedulerStateError,
} from "../deadline.js";
import {
  type DeadlineRecorder,
  deferred,
  dueIn,
  dueNow,
  OTHER_ROOM,
  ROOM,
  recordDeadlines,
  sleep,
  waitForValue,
} from "./deadlineTestHelpers.js";

/** Every harness caps running handlers at this number. */
export const CONTRACT_MAX_CONCURRENT_HANDLERS = 2;
/** Every harness gives up on a handler after this long. */
export const CONTRACT_HANDLER_TIMEOUT_MS = 500;

export interface DeadlineSchedulerHarness {
  readonly scheduler: DeadlineScheduler;
  /** The scheduler's logs. */
  readonly logs: CapturedLogs;
  /** Deadlines stored and not yet completed or cancelled. */
  pendingCount(): Promise<number>;
  /** Releases what the harness opened. The scheduler is stopped first. */
  close(): Promise<void>;
}

export interface DeadlineSchedulerContractOptions {
  /** A failed handler must be retried within about a second. */
  makeHarness(): Promise<DeadlineSchedulerHarness>;
}

type HarnessRef = () => DeadlineSchedulerHarness;

/** Registers the DeadlineScheduler contract tests for one implementation. */
export function registerDeadlineSchedulerContract(
  name: string,
  options: DeadlineSchedulerContractOptions,
): void {
  describe(`DeadlineScheduler contract: ${name}`, () => {
    let harness: DeadlineSchedulerHarness;

    beforeEach(async () => {
      harness = await options.makeHarness();
    });

    afterEach(async () => {
      await harness.scheduler.stop();
      await harness.close();
    });

    registerFiringTests(() => harness);
    registerCancelTests(() => harness);
    registerFailureTests(() => harness);
    registerLifecycleTests(() => harness);
  });
}

async function startAndWaitForSentinel(
  harness: DeadlineSchedulerHarness,
  recorder: DeadlineRecorder,
): Promise<void> {
  harness.scheduler.start(recorder.handler);
  await recorder.waitForCalls("sentinel");
}

function registerFiringTests(current: HarnessRef): void {
  it("fires a due deadline once, with its key", async () => {
    const { scheduler, pendingCount } = current();
    const recorder = recordDeadlines();
    scheduler.start(recorder.handler);

    await scheduler.schedule(dueNow("user-1"));

    await recorder.waitForCalls("user-1");
    await waitForValue(pendingCount, 0);
    expect(recorder.calls).toEqual([
      expect.objectContaining({ kind: "grace_expiry", roomCode: ROOM, subject: "user-1" }),
    ]);
  });

  it("doesn't fire a future deadline early", async () => {
    const recorder = recordDeadlines();
    await current().scheduler.schedule(dueIn(60_000, "later"));
    await current().scheduler.schedule(dueNow("sentinel"));

    await startAndWaitForSentinel(current(), recorder);

    await waitForValue(current().pendingCount, 1);
    expect(recorder.callsFor("later")).toEqual([]);
  });

  it("re-scheduling a key to an earlier time makes it fire then, once", async () => {
    const { scheduler, pendingCount } = current();
    const recorder = recordDeadlines();
    await scheduler.schedule(dueIn(60_000, "user-1"));
    await scheduler.schedule(dueNow("user-1"));
    scheduler.start(recorder.handler);

    await recorder.waitForCalls("user-1");
    await waitForValue(pendingCount, 0);
    expect(recorder.callsFor("user-1")).toHaveLength(1);
  });

  it("re-scheduling a key to a later time keeps it from firing now", async () => {
    const recorder = recordDeadlines();
    await current().scheduler.schedule(dueNow("user-1"));
    await current().scheduler.schedule(dueIn(60_000, "user-1"));
    await current().scheduler.schedule(dueNow("sentinel"));

    await startAndWaitForSentinel(current(), recorder);

    await waitForValue(current().pendingCount, 1);
    expect(recorder.callsFor("user-1")).toEqual([]);
  });

  it("caps the number of running handlers", async () => {
    const { scheduler, pendingCount } = current();
    const gate = deferred();
    const recorder = recordDeadlines(() => gate.promise);
    for (let index = 0; index < 5; index += 1) {
      await scheduler.schedule(dueNow(`user-${index}`));
    }
    scheduler.start(recorder.handler);

    await recorder.waitForTotal(CONTRACT_MAX_CONCURRENT_HANDLERS);
    await sleep(100);
    expect(recorder.calls).toHaveLength(CONTRACT_MAX_CONCURRENT_HANDLERS);
    gate.resolve();
    await recorder.waitForTotal(5);
    await waitForValue(pendingCount, 0);
    expect(new Set(recorder.calls.map((call) => call.subject)).size).toBe(5);
  });
}

function registerCancelTests(current: HarnessRef): void {
  it("cancel prevents firing and is idempotent", async () => {
    const { scheduler } = current();
    const recorder = recordDeadlines();
    const key: DeadlineKey = { kind: "grace_expiry", roomCode: ROOM, subject: "user-1" };
    await scheduler.schedule(dueNow("user-1"));
    await scheduler.cancel(key);
    await scheduler.cancel(key);
    await scheduler.cancel({ ...key, subject: "never-scheduled" });
    await scheduler.schedule(dueNow("sentinel"));

    await startAndWaitForSentinel(current(), recorder);

    await waitForValue(current().pendingCount, 0);
    expect(recorder.callsFor("user-1")).toEqual([]);
  });

  it("cancel only removes the deadline with the same kind", async () => {
    const { scheduler } = current();
    const recorder = recordDeadlines();
    await scheduler.schedule(dueNow("user-1"));
    await scheduler.schedule({ ...dueNow("user-1"), kind: "hint_consent_timeout" });
    await scheduler.cancel({ kind: "grace_expiry", roomCode: ROOM, subject: "user-1" });
    scheduler.start(recorder.handler);

    await recorder.waitForCalls("user-1");
    await waitForValue(current().pendingCount, 0);
    expect(recorder.calls.map((call) => call.kind)).toEqual(["hint_consent_timeout"]);
  });

  it("matches room codes after normalizing them", async () => {
    const { scheduler, pendingCount } = current();
    await scheduler.schedule(dueIn(60_000, "user-1", ROOM.toUpperCase()));

    await scheduler.cancel({ kind: "grace_expiry", roomCode: ROOM, subject: "user-1" });

    expect(await pendingCount()).toBe(0);
  });

  it("cancelRoom prevents firing for every deadline of the room and is idempotent", async () => {
    const { scheduler } = current();
    const recorder = recordDeadlines();
    await scheduler.schedule(dueNow("user-1"));
    await scheduler.schedule({ ...dueNow("request-1"), kind: "hint_consent_timeout" });
    await scheduler.schedule({ ...dueIn(60_000, "room"), kind: "room_idle_check" });
    await scheduler.schedule(dueNow("sentinel", OTHER_ROOM));
    await scheduler.cancelRoom(ROOM);
    await scheduler.cancelRoom(ROOM);
    await scheduler.cancelRoom("zzz-zzz");

    await startAndWaitForSentinel(current(), recorder);

    await waitForValue(current().pendingCount, 0);
    expect(recorder.calls.map((call) => call.subject)).toEqual(["sentinel"]);
  });

  it("rejects invalid input and stores nothing", async () => {
    const { scheduler, pendingCount } = current();
    const badKind = { kind: "lunch", roomCode: ROOM, subject: "user-1" } as unknown as DeadlineKey;

    await expect(scheduler.schedule({ ...dueNow("user-1"), roomCode: "nope" })).rejects.toThrow();
    await expect(scheduler.schedule({ ...dueNow("user-1"), subject: "" })).rejects.toThrow();
    await expect(scheduler.schedule({ ...dueNow("user-1"), dueAt: 1.5 })).rejects.toThrow();
    await expect(scheduler.cancel(badKind)).rejects.toThrow();
    await expect(scheduler.cancelRoom("nope")).rejects.toThrow();

    expect(await pendingCount()).toBe(0);
  });
}

function registerFailureTests(current: HarnessRef): void {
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
}

function registerLifecycleTests(current: HarnessRef): void {
  it("stop waits for a running handler, then nothing more fires", async () => {
    const { scheduler } = current();
    const gate = deferred();
    const recorder = recordDeadlines((deadline) =>
      deadline.subject === "user-1" ? gate.promise : Promise.resolve(),
    );
    await scheduler.schedule(dueNow("user-1"));
    scheduler.start(recorder.handler);
    await recorder.waitForCalls("user-1");

    let isStopped = false;
    const stopping = scheduler.stop().then(() => {
      isStopped = true;
    });
    await sleep(50);
    expect(isStopped).toBe(false);
    gate.resolve();
    await stopping;

    await scheduler.schedule(dueNow("user-2"));
    await sleep(100);
    expect(recorder.callsFor("user-2")).toEqual([]);
  });

  it("stop resolves when start was never called, and can be called again", async () => {
    await current().scheduler.stop();
    await current().scheduler.stop();
  });

  it("start can only be called once, and not after stop", async () => {
    const { scheduler } = current();
    scheduler.start(recordDeadlines().handler);
    expect(() => scheduler.start(recordDeadlines().handler)).toThrow(DeadlineSchedulerStateError);

    await scheduler.stop();
    expect(() => scheduler.start(recordDeadlines().handler)).toThrow(DeadlineSchedulerStateError);
  });
}

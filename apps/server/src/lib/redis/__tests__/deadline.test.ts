import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackProcessFailures } from "../../../__tests__/helpers/redisTestHelper.js";
import { RedisDeadlineError, withDeadline } from "../deadline.js";

describe("withDeadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with the value when the promise settles in time", async () => {
    await expect(
      withDeadline(Promise.resolve("PONG"), { operation: "PING", timeoutMs: 100 }),
    ).resolves.toBe("PONG");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes on the promise's own rejection", async () => {
    const failure = new Error("connection reset");

    await expect(
      withDeadline(Promise.reject(failure), { operation: "GET", timeoutMs: 100 }),
    ).rejects.toBe(failure);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with a typed error when the promise is late", async () => {
    const late = withDeadline(new Promise<never>(() => undefined), {
      operation: "EVAL",
      timeoutMs: 250,
    });
    const outcome = late.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(250);

    const error = await outcome;
    expect(error).toBeInstanceOf(RedisDeadlineError);
    expect(error).toMatchObject({ operation: "EVAL", timeoutMs: 250 });
    expect((error as Error).message).toBe("Redis EVAL got no reply within 250ms");
  });

  it("doesn't leave a late rejection unhandled", async () => {
    vi.useRealTimers();
    const tracker = trackProcessFailures();
    let rejectLate: (error: Error) => void = () => undefined;
    const pending = new Promise<never>((_, reject) => {
      rejectLate = reject;
    });

    await expect(withDeadline(pending, { operation: "GET", timeoutMs: 1 })).rejects.toBeInstanceOf(
      RedisDeadlineError,
    );
    rejectLate(new Error("socket closed"));
    await tracker.settle();

    expect(tracker.failures).toEqual([]);
    tracker.dispose();
  });

  it("doesn't keep the process alive while it waits", () => {
    vi.useRealTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      void withDeadline(new Promise<never>(() => undefined), {
        operation: "GET",
        timeoutMs: 60_000,
      }).catch(() => undefined);

      const timer = setTimeoutSpy.mock.results[0]?.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
      clearTimeout(timer);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });
});

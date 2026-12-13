import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CircuitState, createCircuitBreaker } from "../circuitBreaker.js";
import { DependencyError } from "../dependencyError.js";

// AC-XC4: a half open breaker lets 1 trial call through. Calls made while the trial runs fail at
// once with the circuit-open error and aren't sent. The trial's success closes the breaker, and its
// failure opens it again. wouldReject() tells a caller whether a call would be refused.

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const RESET_MS = 5_000;

async function halfOpenBreaker(onStateChange?: (from: CircuitState, to: CircuitState) => void) {
  const cb = createCircuitBreaker({
    name: "judge0",
    failureThreshold: 1,
    resetTimeoutMs: RESET_MS,
    onStateChange,
  });
  await expect(
    cb.execute(async () => {
      throw new Error("fail");
    }),
  ).rejects.toThrow("fail");
  vi.advanceTimersByTime(RESET_MS);
  expect(cb.getState()).toBe("half_open");
  return cb;
}

describe("half open breaker (AC-XC4)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the first call as the trial and refuses calls made while it runs", async () => {
    const cb = await halfOpenBreaker();
    const trialResult = deferred<string>();
    const trialFn = vi.fn(() => trialResult.promise);

    const trial = cb.execute(trialFn);
    expect(trialFn).toHaveBeenCalledTimes(1);

    const secondFn = vi.fn(async () => "second");
    const thirdFn = vi.fn(async () => "third");
    const second = await cb.execute(secondFn).catch((error: unknown) => error);
    const third = await cb.execute(thirdFn).catch((error: unknown) => error);

    expect(secondFn).not.toHaveBeenCalled();
    expect(thirdFn).not.toHaveBeenCalled();
    for (const refused of [second, third]) {
      expect(refused).toBeInstanceOf(DependencyError);
      expect(refused).toMatchObject({ dependency: "judge0", errorType: "circuit_open" });
    }
    expect(cb.getState()).toBe("half_open");

    trialResult.resolve("trial ok");
    await expect(trial).resolves.toBe("trial ok");
  });

  it("closes when the trial succeeds and then passes calls again", async () => {
    const changes: Array<[CircuitState, CircuitState]> = [];
    const cb = await halfOpenBreaker((from, to) => changes.push([from, to]));
    const trialResult = deferred<string>();

    const trial = cb.execute(() => trialResult.promise);
    await expect(cb.execute(async () => "during")).rejects.toMatchObject({
      errorType: "circuit_open",
    });
    trialResult.resolve("ok");
    await trial;

    expect(cb.getState()).toBe("closed");
    expect(changes.at(-1)).toEqual(["half_open", "closed"]);
    const first = cb.execute(async () => "a");
    const second = cb.execute(async () => "b");
    await expect(Promise.all([first, second])).resolves.toEqual(["a", "b"]);
  });

  it("opens again when the trial fails, and allows a new trial after the reset timeout", async () => {
    const cb = await halfOpenBreaker();
    const trialResult = deferred<string>();

    const trial = cb.execute(() => trialResult.promise);
    const refusedFn = vi.fn(async () => "refused");
    await expect(cb.execute(refusedFn)).rejects.toMatchObject({ errorType: "circuit_open" });
    trialResult.reject(new Error("trial failed"));
    await expect(trial).rejects.toThrow("trial failed");

    expect(cb.getState()).toBe("open");
    expect(refusedFn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(RESET_MS);
    expect(cb.getState()).toBe("half_open");
    const nextTrial = vi.fn(async () => "recovered");
    await expect(cb.execute(nextTrial)).resolves.toBe("recovered");
    expect(nextTrial).toHaveBeenCalledTimes(1);
    expect(cb.getState()).toBe("closed");
  });

  it("refused calls during the trial don't change the breaker's state", async () => {
    const changes: Array<[CircuitState, CircuitState]> = [];
    const cb = await halfOpenBreaker((from, to) => changes.push([from, to]));
    const before = changes.length;
    const trialResult = deferred<string>();

    const trial = cb.execute(() => trialResult.promise);
    for (let i = 0; i < 5; i++) {
      await cb.execute(async () => "x").catch(() => {});
    }

    expect(cb.getState()).toBe("half_open");
    expect(changes.length).toBe(before);
    trialResult.resolve("ok");
    await trial;
    expect(cb.getState()).toBe("closed");
  });

  it("reset() during a trial clears the trial, so calls pass at once", async () => {
    const cb = await halfOpenBreaker();
    const trialResult = deferred<string>();
    const trial = cb.execute(() => trialResult.promise);

    cb.reset();

    expect(cb.getState()).toBe("closed");
    expect(cb.wouldReject()).toBe(false);
    await expect(cb.execute(async () => "after reset")).resolves.toBe("after reset");
    trialResult.resolve("late");
    await trial;
  });
});

describe("wouldReject()", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is false while closed", () => {
    const cb = createCircuitBreaker({ name: "test" });
    expect(cb.wouldReject()).toBe(false);
  });

  it("is true while open", async () => {
    const cb = createCircuitBreaker({ name: "test", failureThreshold: 1 });
    await cb
      .execute(async () => {
        throw new Error("fail");
      })
      .catch(() => {});
    expect(cb.getState()).toBe("open");
    expect(cb.wouldReject()).toBe(true);
  });

  it("is false while half open with no trial running", async () => {
    const cb = await halfOpenBreaker();
    expect(cb.wouldReject()).toBe(false);
  });

  it("is true while half open with the trial running, and false once it ends", async () => {
    const cb = await halfOpenBreaker();
    const trialResult = deferred<string>();

    const trial = cb.execute(() => trialResult.promise);
    expect(cb.wouldReject()).toBe(true);

    trialResult.resolve("ok");
    await trial;
    expect(cb.wouldReject()).toBe(false);
  });

  it("is true again after a failed trial reopens the breaker", async () => {
    const cb = await halfOpenBreaker();
    await cb
      .execute(async () => {
        throw new Error("trial failed");
      })
      .catch(() => {});
    expect(cb.getState()).toBe("open");
    expect(cb.wouldReject()).toBe(true);
  });

  it("doesn't run anything or change state", async () => {
    const changes: Array<[CircuitState, CircuitState]> = [];
    const cb = await halfOpenBreaker((from, to) => changes.push([from, to]));
    const before = changes.length;

    cb.wouldReject();
    cb.wouldReject();

    expect(cb.getState()).toBe("half_open");
    expect(changes.length).toBe(before);
    await expect(cb.execute(async () => "trial")).resolves.toBe("trial");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomTimers } from "../roomTimers.js";

describe("RoomTimers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs a timer once after its delay", () => {
    const timers = new RoomTimers();
    const run = vi.fn();

    timers.set("abc-def", "user-1", 1_000, run);
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("restarts a timer set again with the same key", () => {
    const timers = new RoomTimers();
    const first = vi.fn();
    const second = vi.fn();

    timers.set("abc-def", "user-1", 1_000, first);
    timers.set("ABC-DEF", "user-1", 2_000, second);
    vi.advanceTimersByTime(2_000);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("counts the timers still pending for a room", () => {
    const timers = new RoomTimers();
    timers.set("abc-def", "a", 1_000, () => {});
    timers.set("abc-def", "b", 2_000, () => {});

    expect(timers.pendingCount("ABC-DEF")).toBe(2);
    vi.advanceTimersByTime(1_000);
    expect(timers.pendingCount("abc-def")).toBe(1);
    expect(timers.pendingCount("ghi-jkm")).toBe(0);
  });

  it("clears one timer, one room's timers, or all of them", () => {
    const timers = new RoomTimers();
    const runs = { a: vi.fn(), b: vi.fn(), c: vi.fn(), d: vi.fn() };
    timers.set("abc-def", "a", 1_000, runs.a);
    timers.set("abc-def", "b", 1_000, runs.b);
    timers.set("ghi-jkm", "c", 1_000, runs.c);
    timers.set("npq-rst", "d", 1_000, runs.d);

    timers.clear("abc-def", "a");
    timers.clearRoom("abc-def");
    timers.clearAll();
    vi.advanceTimersByTime(1_000);

    expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

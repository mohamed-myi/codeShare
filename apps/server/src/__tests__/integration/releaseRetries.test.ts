import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleReleaseRetry } from "../../handlers/releaseRetries.js";
import { RoomTimers } from "../../lib/roomTimers.js";

describe("release retries", () => {
  let timers: RoomTimers;

  beforeEach(() => {
    vi.useFakeTimers();
    timers = new RoomTimers();
  });

  afterEach(() => {
    timers.clearAll();
    vi.useRealTimers();
  });

  it("runs each retry after its delay and gives up after the last one", () => {
    const run = vi.fn();
    const delays: Array<number | null> = [];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const retry = { roomCode: "abc-xyz", key: `k${attempt}`, attempt };
      delays.push(scheduleReleaseRetry(timers, retry, run));
    }
    vi.advanceTimersByTime(8_000);

    expect(delays).toEqual([500, 1_000, 2_000, 4_000, 8_000, null]);
    expect(run).toHaveBeenCalledTimes(5);
  });

  it("replaces a waiting retry that has the same key", () => {
    const first = vi.fn();
    const second = vi.fn();

    scheduleReleaseRetry(timers, { roomCode: "abc-xyz", key: "disconnect:s1", attempt: 0 }, first);
    scheduleReleaseRetry(timers, { roomCode: "abc-xyz", key: "disconnect:s1", attempt: 0 }, second);
    vi.advanceTimersByTime(500);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("drops the retries of a room this instance cleans up", () => {
    const destroyed = vi.fn();
    const other = vi.fn();
    scheduleReleaseRetry(
      timers,
      { roomCode: "abc-def", key: "disconnect:s1", attempt: 0 },
      destroyed,
    );
    scheduleReleaseRetry(timers, { roomCode: "abc-xyz", key: "disconnect:s2", attempt: 0 }, other);

    timers.clearRoom("abc-def");
    vi.advanceTimersByTime(500);

    expect(destroyed).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });
});

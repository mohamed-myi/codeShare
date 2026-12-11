import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleReleaseRetry } from "../../handlers/releaseRetries.js";
import { roomManager } from "../../models/RoomManager.js";

describe("release retries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    roomManager.resetRooms();
    vi.useRealTimers();
  });

  it("runs each retry after its delay and gives up after the last one", () => {
    const run = vi.fn();
    const delays: Array<number | null> = [];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      delays.push(scheduleReleaseRetry({ roomCode: "abc-xyz", key: `k${attempt}`, attempt }, run));
    }
    vi.advanceTimersByTime(8_000);

    expect(delays).toEqual([500, 1_000, 2_000, 4_000, 8_000, null]);
    expect(run).toHaveBeenCalledTimes(5);
  });

  it("replaces a waiting retry that has the same key", () => {
    const first = vi.fn();
    const second = vi.fn();

    scheduleReleaseRetry({ roomCode: "abc-xyz", key: "disconnect:s1", attempt: 0 }, first);
    scheduleReleaseRetry({ roomCode: "abc-xyz", key: "disconnect:s1", attempt: 0 }, second);
    vi.advanceTimersByTime(500);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("drops the retries of a room destroyed on this instance", () => {
    const room = roomManager.createRoom("collaboration");
    const destroyed = vi.fn();
    const other = vi.fn();
    scheduleReleaseRetry({ roomCode: room.roomCode, key: "disconnect:s1", attempt: 0 }, destroyed);
    scheduleReleaseRetry({ roomCode: "abc-xyz", key: "disconnect:s2", attempt: 0 }, other);

    roomManager.destroyRoom(room.roomCode);
    vi.advanceTimersByTime(500);

    expect(destroyed).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });
});

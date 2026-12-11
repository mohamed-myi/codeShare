import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import { MemoryDeadlineScheduler } from "../deadlines/memoryDeadlineScheduler.js";
import { announceReleasedUsers } from "../releasedUsers.js";

const ROOM = "abc-xyz";

describe("announceReleasedUsers", () => {
  let deadlines: MemoryDeadlineScheduler;
  const emit = vi.fn();
  const except = vi.fn(() => ({ emit }));
  const to = vi.fn(() => ({ except }));
  const io = { to } as unknown as Server;

  beforeEach(() => {
    vi.useFakeTimers();
    emit.mockClear();
    except.mockClear();
    to.mockClear();
    deadlines = new MemoryDeadlineScheduler({ logger: captureLogs().logger });
  });

  afterEach(async () => {
    await deadlines.stop();
    vi.useRealTimers();
  });

  it("tells the room who left, except each user's own socket, and starts each grace period", async () => {
    const schedule = vi.spyOn(deadlines, "schedule");
    const announce = announceReleasedUsers({
      getIo: () => io,
      deadlines,
      logger: captureLogs().logger,
    });

    await announce(
      ROOM,
      [
        { userId: "user-1", graceEndsAtMs: 5_000, socketId: "socket-1" },
        { userId: "user-2", graceEndsAtMs: 6_000, socketId: "socket-2" },
      ],
      4,
    );

    expect(to).toHaveBeenCalledWith(ROOM);
    expect(except.mock.calls).toEqual([["socket-1"], ["socket-2"]]);
    expect(emit.mock.calls).toEqual([
      [SocketEvents.USER_LEFT, { userId: "user-1", stateVersion: 4 }],
      [SocketEvents.USER_LEFT, { userId: "user-2", stateVersion: 4 }],
    ]);
    expect(schedule.mock.calls).toEqual([
      [{ kind: "grace_expiry", roomCode: ROOM, subject: "user-1", dueAt: 5_000 }],
      [{ kind: "grace_expiry", roomCode: ROOM, subject: "user-2", dueAt: 6_000 }],
    ]);
  });

  it("logs a grace period it couldn't start and still tells the room", async () => {
    vi.spyOn(deadlines, "schedule").mockRejectedValue(new Error("down"));
    const logs = captureLogs();
    const announce = announceReleasedUsers({ getIo: () => io, deadlines, logger: logs.logger });

    await announce(ROOM, [{ userId: "user-1", graceEndsAtMs: 5_000, socketId: "socket-1" }], 4);

    expect(emit).toHaveBeenCalledWith(SocketEvents.USER_LEFT, {
      userId: "user-1",
      stateVersion: 4,
    });
    expect(logs.entries()).toContainEqual(
      expect.objectContaining({ event: "released_user_grace_failed", user_id: "user-1" }),
    );
  });

  it("starts grace periods before the server listens", async () => {
    const announce = announceReleasedUsers({
      getIo: () => undefined,
      deadlines,
      logger: captureLogs().logger,
    });

    await announce(ROOM, [{ userId: "user-1", graceEndsAtMs: 5_000, socketId: "socket-1" }], 4);

    expect(deadlines.pendingCount()).toBe(1);
  });
});

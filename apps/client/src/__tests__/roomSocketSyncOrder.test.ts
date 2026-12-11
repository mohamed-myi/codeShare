import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  joinedAt,
  PENDING_HINT,
  problemLoadedAt,
  ROOM_CODE,
  setupOrderedRoom,
  syncAt,
} from "./utils/roomOrderFixtures.ts";

describe("room socket bindings: full room state order", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a full state older than one already applied and logs it at debug level", () => {
    const { handlers, logger, state } = setupOrderedRoom();

    handlers.onRoomSync(syncAt(6, { hintsUsed: 2 }));
    handlers.onRoomSync(syncAt(5, { hintsUsed: 1 }));

    expect(state().hintsUsed).toBe(2);
    expect(logger.debug).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: CLIENT_LOG_EVENTS.CLIENT_ROOM_SYNC_STALE_IGNORED,
        roomCode: ROOM_CODE,
        context: { state_version: 5, applied_state_version: 6 },
      }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("applies a full state with the same version again", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5));
    handlers.onProblemError({ message: "Failed." });

    handlers.onRoomSync(syncAt(5));

    expect(state().lastError).toBeNull();
  });

  it("ignores a late full state after a newer PROBLEM_LOADED", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(6, "p2"));

    handlers.onRoomSync(syncAt(5, { problemId: "p1" }));

    expect(state().problemId).toBe("p2");
    expect(state().currentProblem?.id).toBe("p2");
  });

  it("ignores a late full state after a newer hint event", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5, { pendingHintRequest: PENDING_HINT }));
    handlers.onHintDone({ fullHint: "Use a map.", hintsRemaining: 1, stateVersion: 6 });

    handlers.onRoomSync(syncAt(5, { pendingHintRequest: PENDING_HINT }));

    expect(state()).toMatchObject({ hintsUsed: 1, hintText: "Use a map." });
    expect(state().pendingHintRequest).toBeNull();
  });

  it("keeps the unlock time of the newer run when an older state without a run arrives", () => {
    const { handlers, lockExpiries } = setupOrderedRoom();

    handlers.onRoomSync(syncAt(6, { executionInProgress: true, executionStaleInMs: 5_000 }));
    handlers.onRoomSync(syncAt(5, { executionInProgress: false }));
    vi.advanceTimersByTime(5_000);

    expect(lockExpiries()).toBe(1);
  });

  it("applies a full state without a version, and still drops an older versioned one", () => {
    const { handlers, state } = setupOrderedRoom();

    handlers.onRoomSync(syncAt(5));
    handlers.onRoomSync(syncAt(undefined, { hintsUsed: 2 }));
    handlers.onRoomSync(syncAt(4, { hintsUsed: 0 }));

    expect(state().hintsUsed).toBe(2);
  });

  it("applies a lower version after this user's own join, but not after the partner's", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { hintsUsed: 2 }));

    handlers.onUserJoined(joinedAt(10, false));
    handlers.onRoomSync(syncAt(3, { hintsUsed: 0 }));
    expect(state().hintsUsed).toBe(2);

    handlers.onUserJoined(joinedAt(3, true));
    handlers.onRoomSync(syncAt(2, { hintsUsed: 1 }));
    handlers.onRoomSync(syncAt(3, { hintsUsed: 0 }));
    expect(state().hintsUsed).toBe(0);
  });

  it("applies a lower version from a room created again with the same code", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(9, "p1"));

    handlers.onRoomSync(syncAt(1, { createdAt: "2026-01-02T00:00:00.000Z", problemId: null }));
    handlers.onProblemLoaded(problemLoadedAt(1, "p2"));

    expect(state().problemId).toBe("p2");
    expect(state().currentProblem?.id).toBe("p2");
  });
});

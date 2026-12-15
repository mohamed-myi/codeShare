import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYNC_FIELDS } from "../reducers/roomSyncFields.ts";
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
        context: { state_version: 5, skipped_fields: SYNC_FIELDS },
      }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("applies a full state with the same version again", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5));
    handlers.onProblemError({ message: "Failed." });

    handlers.onRoomSync(syncAt(5, { hintLimit: 3 }));

    expect(state().hintLimit).toBe(3);
    expect(state().lastError).toBe("Failed.");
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

    expect(state()).toMatchObject({ hintsUsed: 1, hintTexts: ["Use a map."] });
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

  it("keeps a newer problem that arrived before this user's own join", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onProblemLoaded(problemLoadedAt(6, "p2"));

    handlers.onUserJoined(joinedAt(5, true));
    handlers.onRoomSync(syncAt(5, { problemId: "p1", submissionsUsed: 3 }));
    handlers.onProblemLoaded(problemLoadedAt(5, "p1"));

    expect(state()).toMatchObject({ problemId: "p2", submissionsUsed: 3, currentUserId: "user-1" });
    expect(state().currentProblem?.id).toBe("p2");
  });

  it("keeps a newer run that arrived before the join, and takes the rest of the join's state", () => {
    const { handlers, state, lockExpiries } = setupOrderedRoom();
    handlers.onExecutionStarted({
      executionType: "run",
      executionStaleInMs: 5_000,
      stateVersion: 6,
    });

    handlers.onUserJoined(joinedAt(5, true));
    handlers.onRoomSync(syncAt(5, { executionInProgress: false, hintsUsed: 1 }));

    expect(state()).toMatchObject({ executionInProgress: true, hintsUsed: 1, problemId: "p1" });
    vi.advanceTimersByTime(5_000);
    expect(lockExpiries()).toBe(1);
  });

  it("keeps the join state's hint count, request and test cases when its problem arrives", () => {
    const { handlers, state } = setupOrderedRoom();
    const testCase = { input: { n: 3 }, expectedOutput: 3 };
    handlers.onUserJoined(joinedAt(5, true));
    handlers.onRoomSync(
      syncAt(5, { hintsUsed: 1, pendingHintRequest: PENDING_HINT, customTestCases: [testCase] }),
    );

    handlers.onProblemLoaded(problemLoadedAt(5, "p1"));

    expect(state()).toMatchObject({
      hintsUsed: 1,
      pendingHintRequest: PENDING_HINT,
      customTestCases: [testCase],
    });
    expect(state().currentProblem?.id).toBe("p1");
  });

  it("keeps the newest state when this user joins the same room again", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { hintsUsed: 2 }));

    handlers.onUserJoined(joinedAt(9, true));
    handlers.onRoomSync(syncAt(8, { hintsUsed: 1 }));

    expect(state().hintsUsed).toBe(2);
  });

  it("clears a cancelled hint request from an older state after a newer join", () => {
    const { handlers, state } = setupOrderedRoom();
    const bob = { id: "user-2", displayName: "Bob", role: "peer" as const };
    handlers.onRoomSync(
      syncAt(5, { pendingHintRequest: PENDING_HINT, users: [{ ...bob, connected: true }] }),
    );

    handlers.onUserJoined(joinedAt(8, false));
    handlers.onRoomSync(syncAt(7, { users: [{ ...bob, connected: false }] }));

    expect(state().pendingHintRequest).toBeNull();
    expect(state().users).toEqual([{ ...bob, connected: true }]);
  });

  it("applies a lower version from a room created again with the same code", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(9, "p1"));

    handlers.onRoomSync(syncAt(1, { createdAt: "2026-01-02T00:00:00.000Z", problemId: null }));
    handlers.onProblemLoaded(problemLoadedAt(2, "p2"));

    expect(state().problemId).toBe("p2");
    expect(state().currentProblem?.id).toBe("p2");
  });
});

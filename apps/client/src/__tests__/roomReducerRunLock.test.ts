import type { ProblemLoadedPayload, RoomState } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

const locked: ClientRoomState = { ...initialRoomState, problemId: "p1", executionInProgress: true };

function problemLoaded(id: string): ProblemLoadedPayload {
  return {
    problem: {
      id,
      slug: `slug-${id}`,
      title: `Problem ${id}`,
      difficulty: "easy",
      category: "Arrays",
      description: "...",
      constraints: [],
      hasSolution: false,
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
    visibleTestCases: [],
    boilerplate: "",
    parameterNames: [],
  };
}

describe("roomReducer run lock", () => {
  it("keeps the lock on an error while another run is still active", () => {
    const next = roomReducer(locked, {
      type: "EXECUTION_ERROR",
      payload: {
        errorType: "api_error",
        message: "Execution was cancelled because another run started.",
        isRunStillActive: true,
      },
    });

    expect(next.executionInProgress).toBe(true);
    expect(next.lastError).toBe("Execution was cancelled because another run started.");
  });

  it("unlocks on an error when no other run is active", () => {
    const next = roomReducer(locked, {
      type: "EXECUTION_ERROR",
      payload: { errorType: "api_error", message: "Cancelled.", isRunStillActive: false },
    });

    expect(next.executionInProgress).toBe(false);
  });

  it("unlocks when a different problem loads", () => {
    const next = roomReducer(locked, { type: "PROBLEM_LOADED", payload: problemLoaded("p2") });

    expect(next.executionInProgress).toBe(false);
  });

  it("keeps the lock when the current problem loads again after a sync", () => {
    const next = roomReducer(locked, { type: "PROBLEM_LOADED", payload: problemLoaded("p1") });

    expect(next.executionInProgress).toBe(true);
  });

  it("unlocks when the run lock expires", () => {
    const next = roomReducer(locked, { type: "EXECUTION_LOCK_EXPIRED" });

    expect(next.executionInProgress).toBe(false);
  });

  it("doesn't keep the stale time from a sync in state", () => {
    const sync: RoomState = {
      ...initialRoomState,
      roomCode: "abc-xyz",
      executionInProgress: true,
      executionStaleInMs: 5_000,
    };

    const next = roomReducer(initialRoomState, { type: "ROOM_SYNC", payload: sync });

    expect(next.executionInProgress).toBe(true);
    expect(next).not.toHaveProperty("executionStaleInMs");
  });
});

describe("roomReducer solution reveal", () => {
  it("shows a solution for the current problem", () => {
    const next = roomReducer(locked, {
      type: "SOLUTION_REVEALED",
      payload: { solution: "def solve(): pass", problemId: "p1" },
    });

    expect(next.solution).toBe("def solve(): pass");
  });

  it("shows a solution with no problem id from an older server", () => {
    const next = roomReducer(locked, {
      type: "SOLUTION_REVEALED",
      payload: { solution: "def solve(): pass" },
    });

    expect(next.solution).toBe("def solve(): pass");
  });

  it("drops a solution for a problem that is no longer current", () => {
    const switched = roomReducer(locked, { type: "PROBLEM_LOADED", payload: problemLoaded("p2") });

    const next = roomReducer(switched, {
      type: "SOLUTION_REVEALED",
      payload: { solution: "old solution", problemId: "p1" },
    });

    expect(next).toBe(switched);
    expect(next.solution).toBeNull();
  });
});

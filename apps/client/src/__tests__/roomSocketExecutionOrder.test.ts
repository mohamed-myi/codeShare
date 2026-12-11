import type { ExecutionResultPayload } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problemLoadedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

function resultAt(stateVersion: number): ExecutionResultPayload {
  return { type: "run", passed: 1, total: 1, cases: [], userStdout: "", stateVersion };
}

describe("room socket bindings: run event order", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores an older run start after a newer state without a run", () => {
    const { handlers, state, lockExpiries } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { executionInProgress: false }));

    handlers.onExecutionStarted({
      executionType: "run",
      executionStaleInMs: 5_000,
      stateVersion: 6,
    });

    expect(state().executionInProgress).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(lockExpiries()).toBe(0);
  });

  it("shows an older result without the version, and keeps the newer run locked", () => {
    const { handlers, state, lockExpiries } = setupOrderedRoom();
    handlers.onExecutionStarted({
      executionType: "run",
      executionStaleInMs: 5_000,
      stateVersion: 9,
    });

    handlers.onExecutionResult(resultAt(8));

    expect(state().executionInProgress).toBe(true);
    expect(state().executionResult).toEqual({
      type: "run",
      passed: 1,
      total: 1,
      cases: [],
      userStdout: "",
    });
    vi.advanceTimersByTime(5_000);
    expect(lockExpiries()).toBe(1);
  });

  it("shows an older result after a newer state for the same problem", () => {
    const { handlers, state, lockExpiries } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p1" }));
    handlers.onRoomSync(
      syncAt(9, { problemId: "p1", executionInProgress: true, executionStaleInMs: 5_000 }),
    );

    handlers.onExecutionResult(resultAt(8));

    expect(state().executionResult).toMatchObject({ passed: 1, total: 1 });
    expect(state().executionInProgress).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(lockExpiries()).toBe(1);
  });

  it("drops an older result for the problem a newer switch replaced", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(9, "p2"));

    handlers.onExecutionResult(resultAt(8));

    expect(state().executionResult).toBeNull();
  });

  it("shows an older run error's message and keeps the newer run locked", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onExecutionStarted({
      executionType: "run",
      executionStaleInMs: 5_000,
      stateVersion: 9,
    });

    handlers.onExecutionError({ errorType: "api_error", message: "Run failed.", stateVersion: 8 });

    expect(state()).toMatchObject({ executionInProgress: true, lastError: "Run failed." });
  });

  it("ignores an older renewal, so it can't move the newer run's unlock time", () => {
    const { handlers, lockExpiries } = setupOrderedRoom();
    handlers.onExecutionStarted({
      executionType: "run",
      executionStaleInMs: 10_000,
      stateVersion: 9,
    });

    handlers.onExecutionRenewed({ executionStaleInMs: 2_000, stateVersion: 8 });

    vi.advanceTimersByTime(2_000);
    expect(lockExpiries()).toBe(0);
    vi.advanceTimersByTime(8_000);
    expect(lockExpiries()).toBe(1);
  });
});

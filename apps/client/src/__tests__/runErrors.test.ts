import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { roomReducer } from "../reducers/roomReducer.ts";
import { joinedAt, problemLoadedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

describe("Run errors in Results", () => {
  it.each([
    SocketEvents.CODE_RUN,
    SocketEvents.CODE_SUBMIT,
  ])("keeps a rejected %s through dismissal and other errors", (event) => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(1));
    handlers.onEventRejected({ event, reason: "Limit." });
    expect(state()).toMatchObject({ runError: "Limit.", lastError: "Limit." });
    expect(roomReducer(state(), { type: "ERROR_DISMISSED" })).toMatchObject({
      lastError: null,
      runError: "Limit.",
    });
    handlers.onHintError({ message: "Hint failed." });
    handlers.onRoomSync(syncAt(2, { interviewerEnabled: true }));
    expect(state()).toMatchObject({ lastError: "Hint failed.", runError: "Limit." });
    handlers.onEventRejected({ event: SocketEvents.SOLUTION_REVEAL, reason: "Denied." });
    expect(state()).toMatchObject({ lastError: "Denied.", runError: "Limit." });
    handlers.onUserJoined(joinedAt(3, true));
    expect(state()).toMatchObject({ lastError: null, runError: "Limit." });
    handlers.onRoomSync(syncAt(4, { problemId: "p2" }));
    expect(state().runError).toBeNull();
  });
  it("shows execution errors until the next run or switch", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(1));
    handlers.onExecutionError({ message: "Timeout", errorType: ExecutionErrorType.TIMEOUT });
    expect(state().runError).toBe("Timeout");
    expect(
      roomReducer(state(), { type: "EXECUTION_STARTED", payload: { executionType: "run" } })
        .runError,
    ).toBeNull();
    expect(
      roomReducer(state(), {
        type: "EXECUTION_RESULT",
        payload: { type: "run", passed: 0, total: 0, cases: [], userStdout: "" },
      }).runError,
    ).toBeNull();
    handlers.onProblemLoaded(problemLoadedAt(2, "p2"));
    expect(state().runError).toBeNull();
  });
});

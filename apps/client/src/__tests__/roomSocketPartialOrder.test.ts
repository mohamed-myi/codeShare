import type { ExecutionResultPayload, InterviewerStatePayload } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import {
  joinedAt,
  PENDING_HINT,
  problemLoadedAt,
  setupOrderedRoom,
  syncAt,
} from "./utils/roomOrderFixtures.ts";

const INTERVIEWER_OFF: InterviewerStatePayload = {
  enabled: false,
  phase: "awaiting_approach",
  transcript: [],
  interventionsUsed: 0,
  interventionLimit: 3,
};

describe("room socket bindings: single-field event order", () => {
  it("ignores an older PROBLEM_LOADED for another problem after a newer full state", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p2", hintsUsed: 1 }));

    handlers.onProblemLoaded(problemLoadedAt(6, "p1"));

    expect(state()).toMatchObject({ problemId: "p2", hintsUsed: 1, currentProblem: null });
  });

  it("takes only the problem detail from an older PROBLEM_LOADED for the problem shown", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(
      syncAt(7, { problemId: "p1", hintsUsed: 1, pendingHintRequest: PENDING_HINT }),
    );

    handlers.onProblemLoaded(problemLoadedAt(6, "p1"));

    expect(state().currentProblem?.id).toBe("p1");
    expect(state().visibleTestCases).toHaveLength(1);
    expect(state().parameterNames).toEqual(["n"]);
    expect(state()).toMatchObject({ hintsUsed: 1, pendingHintRequest: PENDING_HINT });
  });

  it("applies the join's PROBLEM_LOADED after a newer event that sets other fields", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onUserJoined(joinedAt(5, true));
    handlers.onRoomSync(syncAt(5, { problemId: "p1" }));
    handlers.onExecutionRenewed({ executionStaleInMs: 5_000, stateVersion: 6 });

    handlers.onProblemLoaded(problemLoadedAt(5, "p1"));

    expect(state().currentProblem?.id).toBe("p1");
  });

  it("applies hint chunks whatever the order says", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9));

    handlers.onHintChunk({ text: "Use " });
    handlers.onHintChunk({ text: "a map." });

    expect(state()).toMatchObject({ hintText: "Use a map.", isHintStreaming: true });
  });

  it("ignores an older hint prompt or denial after a newer full state", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { pendingHintRequest: PENDING_HINT }));

    handlers.onHintDenied({ stateVersion: 6 });
    handlers.onHintPending({
      ...PENDING_HINT,
      displayName: "Bob",
      hintsUsed: 0,
      hintLimit: 2,
      requestId: "req-0",
      stateVersion: 6,
    });

    expect(state().pendingHintRequest).toEqual(PENDING_HINT);
    expect(state().lastError).toBeNull();
  });

  it("takes only the text of an older delivered hint for the problem shown", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p1", hintsUsed: 1 }));

    handlers.onHintDone({
      fullHint: "Use a map.",
      hintsRemaining: 1,
      problemId: "p1",
      stateVersion: 6,
    });

    expect(state()).toMatchObject({ hintText: "Use a map.", hintsUsed: 1 });
  });

  it.each([
    ["another problem", "p1"],
    ["no problem named", undefined],
  ])("drops an older delivered hint for %s", (_name, problemId) => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(7, "p2"));

    handlers.onHintDone({ fullHint: "Old hint.", hintsRemaining: 1, problemId, stateVersion: 6 });

    expect(state()).toMatchObject({ problemId: "p2", hintText: "", hintsUsed: 0 });
  });

  it("shows the message of an older hint error but keeps the newer request", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { pendingHintRequest: PENDING_HINT }));

    handlers.onHintError({ message: "Hint failed.", stateVersion: 6 });

    expect(state()).toMatchObject({ lastError: "Hint failed.", pendingHintRequest: PENDING_HINT });
  });

  it("ignores an older interviewer state, but applies one without a version", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { interviewerEnabled: true }));

    handlers.onInterviewerState({ ...INTERVIEWER_OFF, stateVersion: 6 });
    expect(state().interviewerEnabled).toBe(true);

    handlers.onInterviewerState(INTERVIEWER_OFF);
    expect(state().interviewerEnabled).toBe(false);
  });

  it("applies single-field events without a version as before", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { problemId: "p1" }));

    handlers.onProblemLoaded(problemLoadedAt(undefined, "p2"));
    handlers.onHintDenied();

    expect(state()).toMatchObject({ problemId: "p2", lastError: "Hint request denied." });
  });

  it("applies older events that only add data, and keeps the version off the stored result", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9));
    const result: ExecutionResultPayload = {
      type: "run",
      passed: 1,
      total: 1,
      cases: [],
      userStdout: "",
      stateVersion: 8,
    };

    handlers.onTestcaseAdded({ testCase: { input: { n: 2 }, expectedOutput: 2 }, stateVersion: 8 });
    handlers.onUserLeft({ userId: "user-2", stateVersion: 8 });
    handlers.onExecutionResult(result);

    expect(state().customTestCases).toHaveLength(1);
    expect(state().executionResult).toEqual({
      type: "run",
      passed: 1,
      total: 1,
      cases: [],
      userStdout: "",
    });
  });

  it("orders a new room incarnation from its own versions", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { problemId: "p1" }));
    handlers.onHintDone({
      fullHint: "Old hint.",
      hintsRemaining: 1,
      problemId: "p1",
      stateVersion: 9,
    });

    handlers.onRoomSync(syncAt(1, { createdAt: "2026-01-02T00:00:00.000Z", problemId: "p2" }));
    handlers.onHintPending({
      ...PENDING_HINT,
      displayName: "Bob",
      hintsUsed: 0,
      hintLimit: 2,
      stateVersion: 2,
    });

    expect(state().pendingHintRequest?.requestId).toBe(PENDING_HINT.requestId);
  });
});

import type { InterviewerStatePayload } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import {
  joinedAt,
  PENDING_HINT,
  problemLoadedAt,
  setupOrderedRoom,
  syncAt,
} from "./utils/roomOrderFixtures.ts";

const CASE_A = { input: { n: 1 }, expectedOutput: 1 };
const CASE_B = { input: { n: 2 }, expectedOutput: 2 };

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

    expect(state()).toMatchObject({ streamingHintText: "Use a map.", isHintStreaming: true });
  });

  it("ignores an older hint prompt after a newer full state", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { pendingHintRequest: PENDING_HINT }));

    handlers.onHintPending({
      ...PENDING_HINT,
      expiresInMs: 30000,
      displayName: "Bob",
      hintsUsed: 0,
      hintLimit: 2,
      requestId: "req-0",
      stateVersion: 6,
    });

    expect(state().pendingHintRequest).toEqual(PENDING_HINT);
    expect(state().lastError).toBeNull();
  });

  it("shows an older denial to the requester but keeps the newer request", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { pendingHintRequest: PENDING_HINT }));

    handlers.onHintDenied({ stateVersion: 6 });

    expect(state()).toMatchObject({
      lastError: null,
      pendingHintRequest: PENDING_HINT,
    });
  });

  it("doesn't count a delivered hint twice when its own state arrived first", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p1", hintsUsed: 1, hintTexts: ["Use a map."] }));

    handlers.onHintDone({
      fullHint: "Use a map.",
      hintsRemaining: 1,
      problemId: "p1",
      stateVersion: 7,
    });

    expect(state()).toMatchObject({ hintTexts: ["Use a map."], hintsUsed: 1 });
  });

  // AC-M3a: the newer state already holds the hint's text, so the list doesn't change.
  it("keeps the newer state's hint list for an older delivered hint for the problem shown", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { problemId: "p1", hintsUsed: 1, hintTexts: ["Use a map."] }));

    handlers.onHintDone({
      fullHint: "Use a map.",
      hintsRemaining: 1,
      problemId: "p1",
      stateVersion: 6,
    });

    expect(state()).toMatchObject({ hintTexts: ["Use a map."], hintsUsed: 1 });
  });

  it.each([
    ["another problem", "p1"],
    ["no problem named", undefined],
  ])("drops an older delivered hint for %s", (_name, problemId) => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(5, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(7, "p2"));

    handlers.onHintDone({ fullHint: "Old hint.", hintsRemaining: 1, problemId, stateVersion: 6 });

    expect(state()).toMatchObject({ problemId: "p2", hintTexts: [], hintsUsed: 0 });
  });

  it("shows the message of an older hint error but keeps the newer request", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { pendingHintRequest: PENDING_HINT }));

    handlers.onHintError({ message: "Hint failed.", stateVersion: 6 });

    expect(state()).toMatchObject({ lastError: "Hint failed.", pendingHintRequest: PENDING_HINT });
  });

  it("ignores an older interviewer state", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { interviewerEnabled: true }));

    handlers.onInterviewerState({ ...INTERVIEWER_OFF, stateVersion: 6 });

    expect(state().interviewerEnabled).toBe(true);
  });

  it("keeps a new session's phase when an older state from the ended problem arrives", () => {
    const { handlers, state } = setupOrderedRoom();
    const ended = { problemId: "p1", interviewerEnabled: true, isInterviewerSessionEnded: true };
    handlers.onRoomSync(syncAt(7, ended));
    expect(state().interviewerPhase).toBe("wrapped");
    handlers.onProblemLoaded(problemLoadedAt(9, "p2"));
    handlers.onInterviewerState({ ...INTERVIEWER_OFF, enabled: true, phase: "awaiting_approach" });

    handlers.onRoomSync(syncAt(8, { ...ended, pendingHintRequest: PENDING_HINT }));

    expect(state()).toMatchObject({ problemId: "p2", interviewerPhase: "awaiting_approach" });
  });

  it("never lets a runner's state without a version turn the interviewer on or off", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { interviewerEnabled: true }));
    handlers.onInterviewerState({ ...INTERVIEWER_OFF, stateVersion: 8 });

    handlers.onInterviewerState({ ...INTERVIEWER_OFF, enabled: true, phase: "coding" });
    expect(state()).toMatchObject({ interviewerEnabled: false, interviewerPhase: "coding" });

    handlers.onRoomSync(syncAt(9, { interviewerEnabled: true }));
    handlers.onInterviewerState(INTERVIEWER_OFF);
    expect(state().interviewerEnabled).toBe(true);
  });

  it("applies single-field events without a version as before", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { problemId: "p1" }));

    handlers.onProblemLoaded(problemLoadedAt(undefined, "p2"));
    handlers.onHintDenied();

    expect(state()).toMatchObject({ problemId: "p2", lastError: null });
  });

  it("skips a test case that a newer full state already holds", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(9, { customTestCases: [CASE_A] }));

    handlers.onTestcaseAdded({ testCase: CASE_A, stateVersion: 8 });

    expect(state().customTestCases).toEqual([CASE_A]);
  });

  it("keeps a newer test case when an older full state arrives", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7));
    handlers.onTestcaseAdded({ testCase: CASE_B, stateVersion: 9 });

    handlers.onRoomSync(syncAt(8, { customTestCases: [CASE_A] }));

    expect(state().customTestCases).toEqual([CASE_A, CASE_B]);
  });

  it("keeps a test case added after a switch that arrives before it", () => {
    const { handlers, state } = setupOrderedRoom();
    handlers.onRoomSync(syncAt(7, { customTestCases: [CASE_A] }));
    handlers.onTestcaseAdded({ testCase: CASE_B, stateVersion: 11 });

    handlers.onProblemLoaded(problemLoadedAt(10, "p2"));
    handlers.onTestcaseAdded({ testCase: CASE_A, stateVersion: 9 });

    expect(state()).toMatchObject({ problemId: "p2", customTestCases: [CASE_B] });
  });

  it("ignores an older leave of a user a newer state shows as connected", () => {
    const { handlers, state } = setupOrderedRoom();
    const bob = { id: "user-2", displayName: "Bob", role: "peer" as const, connected: true };
    handlers.onRoomSync(syncAt(9, { users: [bob] }));

    handlers.onUserLeft({ userId: "user-2", stateVersion: 8 });

    expect(state().users).toEqual([bob]);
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
      expiresInMs: 30000,
      displayName: "Bob",
      hintsUsed: 0,
      hintLimit: 2,
      stateVersion: 2,
    });

    expect(state().pendingHintRequest?.requestId).toBe(PENDING_HINT.requestId);
  });
});

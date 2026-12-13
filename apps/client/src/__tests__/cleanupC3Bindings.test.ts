import type { Socket } from "socket.io-client";
import { describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

function setup() {
  let state: ClientRoomState = initialRoomState;
  const notify = vi.fn();
  const handlers = createRoomSocketHandlers({
    dispatch: (action) => {
      state = roomReducer(state, action);
    },
    notify,
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    roomCode: "abc-xyz",
    socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  return { handlers, notify, state: () => state };
}

const pick = { pickedBy: "Alex", isSwitch: true, isEditorReset: true };

const message = {
  id: "m1",
  role: "interviewer" as const,
  text: "Walk me through your approach.",
  timestamp: "2026-01-01T00:00:00.000Z",
  authorName: "AI interviewer",
  problemId: "p1",
};

function interviewerState(transcript: unknown[], stateVersion = 3) {
  return {
    enabled: true,
    phase: "coding" as const,
    interventionsUsed: 0,
    interventionLimit: 5,
    transcript,
    stateVersion,
  };
}

describe("c3 entry 1: a pick whose room sync arrived first", () => {
  it("still notifies and moves to the Solver when the sync already shows the picked problem", () => {
    const { handlers, notify, state } = setup();
    handlers.onRoomSync(syncAt(6, { problemId: "x" }));
    handlers.onProblemLoaded({ ...problemLoadedAt(6, "x"), ...pick });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: expect.stringContaining("Alex") });
    expect(state().problemPickCount).toBe(1);
  });

  it("gives no notice for an older pick when a newer sync shows another problem", () => {
    const { handlers, notify, state } = setup();
    handlers.onRoomSync(syncAt(7, { problemId: "y" }));
    handlers.onProblemLoaded({ ...problemLoadedAt(5, "x"), ...pick });

    expect(notify).not.toHaveBeenCalled();
    expect(state().problemPickCount).toBe(0);
  });

  it("gives no notice for a load with no picker after a sync with the same problem", () => {
    const { handlers, notify, state } = setup();
    handlers.onRoomSync(syncAt(6, { problemId: "x" }));
    handlers.onProblemLoaded(problemLoadedAt(6, "x"));

    expect(notify).not.toHaveBeenCalled();
    expect(state().problemPickCount).toBe(0);
  });
});

describe("c3 entry 2: the solution notice checks the problem", () => {
  it("gives no notice for a reveal of a problem that isn't shown", () => {
    const { handlers, notify } = setup();
    handlers.onRoomSync(syncAt(4, { problemId: "p1" }));

    handlers.onSolutionRevealed({ solution: "x", problemId: "p2", stateVersion: 5 });

    expect(notify).not.toHaveBeenCalled();
  });

  it("gives the notice for a reveal of the problem shown", () => {
    const { handlers, notify } = setup();
    handlers.onRoomSync(syncAt(4, { problemId: "p1" }));

    handlers.onSolutionRevealed({ solution: "x", problemId: "p1", stateVersion: 5 });

    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("keeps the notice when an older server sends no versions", () => {
    const { handlers, notify } = setup();
    handlers.onRoomSync(syncAt(undefined, { problemId: "p1" }));

    handlers.onSolutionRevealed({ solution: "x", problemId: "p2" });

    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe("c3 entry 6: an older sync keeps who started the run", () => {
  it("keeps the starter's name after an older sync with no starter", () => {
    const { handlers, state } = setup();
    handlers.onRoomSync(syncAt(3));
    handlers.onExecutionStarted({ executionType: "run", startedBy: "Alex", stateVersion: 5 });
    handlers.onRoomSync(syncAt(4, { executionStartedBy: null }));

    expect(state().executionStartedBy).toEqual({ displayName: "Alex", executionType: "run" });
    expect(state().executionInProgress).toBe(true);
  });
});

describe("c3 entry 17: INTERVIEWER_STATE is checked", () => {
  it("changes nothing when a transcript message has no author", () => {
    const { handlers, state } = setup();
    const before = state();
    const { authorName: _authorName, ...noAuthor } = message;

    handlers.onInterviewerState(interviewerState([noAuthor]));

    expect(state()).toBe(before);
  });

  it("applies a valid state", () => {
    const { handlers, state } = setup();

    handlers.onInterviewerState(interviewerState([message]));

    expect(state().interviewerTranscript).toEqual([message]);
    expect(state().interviewerPhase).toBe("coding");
  });

  it("still drops a valid state older than one applied", () => {
    const { handlers, state } = setup();
    handlers.onInterviewerState(interviewerState([message], 5));
    handlers.onInterviewerState(interviewerState([], 4));

    expect(state().interviewerTranscript).toEqual([message]);
  });
});

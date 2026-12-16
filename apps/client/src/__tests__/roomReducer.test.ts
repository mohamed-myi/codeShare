import {
  HINT_LIMIT_BY_DIFFICULTY,
  type ProblemLoadedPayload,
  type RoomState,
  type Scorecard,
  SocketEvents,
} from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

function roomSync(overrides: Partial<RoomState> = {}): RoomState {
  return {
    roomCode: "abc-xyz",
    mode: "collaboration",
    maxUsers: 2,
    users: [],
    problemId: "p1",
    language: "python",
    hintsUsed: 1,
    hintLimit: 2,
    pendingHintRequest: null,
    hintStreamActive: false,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    isEditorResetPending: false,
    interviewerEnabled: false,
    createdAt: "2024-01-01T00:00:00.000Z",
    lastActivityAt: "2024-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const scorecard: Scorecard = {
  correctness: {
    score: 4,
    passed: 10,
    total: 10,
    runAttempts: 2,
    submitAttempts: 1,
    customTestsAdded: 0,
  },
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 3, evidence: [] },
  edgeCases: { score: 2, evidence: [] },
  communication: { score: 3, evidence: [] },
  summary: "Nice work.",
  strengths: [],
  improvements: [],
  problemTitle: "Two Sum",
  durationMs: 600_000,
  generatedAt: "2024-01-01T00:10:00.000Z",
};

function problemLoadedPayload(): ProblemLoadedPayload {
  return {
    problem: {
      id: "p1",
      slug: "two-sum",
      title: "Two Sum",
      difficulty: "easy",
      category: "Arrays & Hashing",
      description: "Given an array...",
      constraints: [],
      hasSolution: false,
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
    visibleTestCases: [],
    boilerplate: "class Solution:\n    pass",
    parameterNames: ["nums"],
  };
}

describe("roomReducer", () => {
  it("handles EXECUTION_STARTED", () => {
    const next = roomReducer(
      { ...initialRoomState, lastError: "Old error" },
      {
        type: "EXECUTION_STARTED",
        payload: { executionType: "run" },
      },
    );
    expect(next.executionInProgress).toBe(true);
    expect(next.executionResult).toBeNull();
    expect(next.lastError).toBeNull();
  });

  it("handles PROBLEM_LOADED", () => {
    const stateWithPriorProblem = {
      ...initialRoomState,
      hintsUsed: 2,
      hintTexts: ["some old hint"],
      streamingHintText: "an old stream",
      customTestCases: [{ input: { x: 1 }, expectedOutput: 1 }],
      pendingHintRequest: { requestedBy: "user1", requestedAt: "2024-01-01", requestId: "r1" },
      executionResult: { type: "run" as const, passed: 1, total: 1, cases: [], userStdout: "" },
      lastError: "old error",
      solution: "revealed solution from the previous problem",
    };

    const payload = {
      problem: {
        id: "p1",
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Arrays & Hashing",
        description: "Given an array...",
        constraints: ["2 <= nums.length <= 10^4"],
        hasSolution: true,
        timeLimitMs: 5000,
        source: "curated" as const,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
      visibleTestCases: [
        {
          id: "tc-1",
          problemId: "p1",
          input: { nums: [2, 7], target: 9 },
          expectedOutput: [0, 1],
          isVisible: true,
          orderIndex: 0,
        },
      ],
      boilerplate: "class Solution:\n    def twoSum(self, nums, target):\n        pass",
      parameterNames: ["nums", "target"],
    };

    const next = roomReducer(stateWithPriorProblem, { type: "PROBLEM_LOADED", payload });

    expect(next.problemId).toBe("p1");
    expect(next.currentProblem).toEqual(payload.problem);
    expect(next.visibleTestCases).toEqual(payload.visibleTestCases);
    expect(next.parameterNames).toEqual(["nums", "target"]);
    expect(next.hintLimit).toBe(HINT_LIMIT_BY_DIFFICULTY.easy);
    expect(next.hintsUsed).toBe(0);
    expect(next.customTestCases).toEqual([]);
    expect(next.pendingHintRequest).toBeNull();
    expect(next.hintTexts).toEqual([]);
    expect(next.streamingHintText).toBe("");
    expect(next.lastError).toBeNull();
    expect(next.executionResult).toBeNull();
    expect(next.solution).toBeNull();
  });

  it("handles PROBLEM_LOADED for hard problem", () => {
    const payload = {
      problem: {
        id: "p2",
        slug: "merge-k-sorted",
        title: "Merge K Sorted Lists",
        difficulty: "hard" as const,
        category: "Linked List",
        description: "...",
        constraints: [],
        hasSolution: true,
        timeLimitMs: 5000,
        source: "curated" as const,
        sourceUrl: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
      visibleTestCases: [],
      boilerplate: "class Solution: ...",
      parameterNames: [],
    };

    const next = roomReducer(initialRoomState, { type: "PROBLEM_LOADED", payload });
    expect(next.hintLimit).toBe(HINT_LIMIT_BY_DIFFICULTY.hard);
  });

  it("handles PROBLEM_ERROR", () => {
    const next = roomReducer(initialRoomState, {
      type: "PROBLEM_ERROR",
      payload: { message: "Problem not found." },
    });
    expect(next.lastError).toBe("Problem not found.");
  });

  it("handles HINT_PENDING", () => {
    const next = roomReducer(initialRoomState, {
      type: "HINT_PENDING",
      payload: {
        requestId: "r1",
        expiresInMs: 30000,
        requestedBy: "user1",
        displayName: "Alice",
        hintsUsed: 0,
        hintLimit: 2,
      },
    });
    expect(next.pendingHintRequest).toBeDefined();
    expect(next.pendingHintRequest?.requestedBy).toBe("user1");
    expect(next.pendingHintRequest?.requestId).toBe("r1");
  });

  it("ROOM_SYNC clears a stream whose HINT_DONE was missed", () => {
    const streaming = { ...initialRoomState, isHintStreaming: true, streamingHintText: "Think " };

    const next = roomReducer(streaming, { type: "ROOM_SYNC", payload: roomSync() });

    expect(next.isHintStreaming).toBe(false);
  });

  it("ROOM_SYNC marks a stream that is still running", () => {
    const next = roomReducer(initialRoomState, {
      type: "ROOM_SYNC",
      payload: roomSync({ hintStreamActive: true }),
    });

    expect(next.isHintStreaming).toBe(true);
  });

  it("keeps a pending editor reset from ROOM_SYNC until a sync clears it", () => {
    const pending = roomReducer(initialRoomState, {
      type: "ROOM_SYNC",
      payload: roomSync({ isEditorResetPending: true }),
    });
    // A join sends the room's problem after its sync, so the load must keep the notice.
    const loaded = roomReducer(pending, {
      type: "PROBLEM_LOADED",
      payload: problemLoadedPayload(),
    });
    const run = roomReducer(loaded, {
      type: "EXECUTION_ERROR",
      payload: { errorType: "editor_reset_pending", message: "Reset the editor." },
    });
    const reset = roomReducer(run, { type: "ROOM_SYNC", payload: roomSync() });

    expect(pending.isEditorResetPending).toBe(true);
    expect(loaded.isEditorResetPending).toBe(true);
    expect(run.isEditorResetPending).toBe(true);
    expect(reset.isEditorResetPending).toBe(false);
  });

  it("ROOM_SYNC keeps the pending request id", () => {
    const pendingHintRequest = { requestedBy: "u2", requestedAt: "2024-01-01", requestId: "r2" };

    const next = roomReducer(initialRoomState, {
      type: "ROOM_SYNC",
      payload: roomSync({ pendingHintRequest }),
    });

    expect(next.pendingHintRequest).toEqual(pendingHintRequest);
  });

  it("ROOM_SYNC shows an interview that ended before the join as complete", () => {
    const next = roomReducer(initialRoomState, {
      type: "ROOM_SYNC",
      payload: roomSync({ interviewerEnabled: true, isInterviewerSessionEnded: true }),
    });

    expect(next.interviewerPhase).toBe("wrapped");
  });

  it("ROOM_SYNC keeps the interviewer's phase while no session ended", () => {
    const coding = { ...initialRoomState, interviewerPhase: "coding" as const };

    const next = roomReducer(coding, {
      type: "ROOM_SYNC",
      payload: roomSync({ interviewerEnabled: true, isInterviewerSessionEnded: false }),
    });

    expect(next.interviewerPhase).toBe("coding");
  });

  it("ROOM_SYNC from an older server without the ended flag treats the session as open", () => {
    const coding = { ...initialRoomState, interviewerPhase: "coding" as const };
    const sync = roomSync({ interviewerEnabled: true });

    const next = roomReducer(coding, { type: "ROOM_SYNC", payload: sync });

    expect("isInterviewerSessionEnded" in sync).toBe(false);
    expect(next.interviewerPhase).toBe("coding");
    expect(next.scorecardPending).toBe(false);
  });

  describe("a scorecard pending before the join", () => {
    const pendingSync = roomSync({ interviewerEnabled: true, isScorecardPending: true });
    const joined = roomReducer(initialRoomState, { type: "ROOM_SYNC", payload: pendingSync });

    it("ROOM_SYNC shows the scorecard as pending and hides End", () => {
      expect(joined.scorecardPending).toBe(true);
      expect(joined.interviewerPhase).toBe("wrapped");
    });

    it("SCORECARD_READY clears it", () => {
      const next = roomReducer(joined, { type: "SCORECARD_READY", payload: scorecard });

      expect(next.scorecardPending).toBe(false);
    });

    it("an interviewer error clears it", () => {
      const next = roomReducer(joined, {
        type: "INTERVIEWER_ERROR",
        payload: { message: "Scorecard generation failed." },
      });

      expect(next.scorecardPending).toBe(false);
    });

    it("a sync with the session ended clears it", () => {
      const next = roomReducer(joined, {
        type: "ROOM_SYNC",
        payload: roomSync({
          interviewerEnabled: true,
          isInterviewerSessionEnded: true,
          isScorecardPending: false,
        }),
      });

      expect(next.scorecardPending).toBe(false);
      expect(next.interviewerPhase).toBe("wrapped");
    });

    it("a sync without the field keeps it", () => {
      const next = roomReducer(joined, {
        type: "ROOM_SYNC",
        payload: roomSync({ interviewerEnabled: true }),
      });

      expect(next.scorecardPending).toBe(true);
    });
  });

  it("handles HINT_ERROR", () => {
    const next = roomReducer(initialRoomState, {
      type: "HINT_ERROR",
      payload: { message: "Hint generation failed." },
    });
    expect(next.lastError).toBe("Hint generation failed.");
  });

  it("handles USER_LEFT by marking user disconnected", () => {
    const withUser = {
      ...initialRoomState,
      users: [{ id: "u1", displayName: "Alice", role: "peer" as const, connected: true }],
    };
    const next = roomReducer(withUser, {
      type: "USER_LEFT",
      payload: { userId: "u1" },
    });
    expect(next.users[0].connected).toBe(false);
  });

  it("USER_JOINED upserts reconnecting user instead of duplicating", () => {
    const withDisconnected = {
      ...initialRoomState,
      users: [{ id: "u1", displayName: "Alice", role: "peer" as const, connected: false }],
    };

    const next = roomReducer(withDisconnected, {
      type: "USER_JOINED",
      payload: {
        userId: "u1",
        displayName: "Alice",
        role: "peer",
        mode: "collaboration",
        reconnectToken: "",
        yjsToken: "",
        isImportEnabled: true,
      },
    });

    expect(next.users).toHaveLength(1);
    expect(next.users[0].id).toBe("u1");
    expect(next.users[0].connected).toBe(true);
  });

  it("USER_JOINED appends new user when not already in list", () => {
    const next = roomReducer(initialRoomState, {
      type: "USER_JOINED",
      payload: {
        userId: "u1",
        displayName: "Alice",
        role: "peer",
        mode: "collaboration",
        reconnectToken: "tok",
        yjsToken: "yjs-tok",
        isImportEnabled: true,
      },
    });

    expect(next.users).toHaveLength(1);
    expect(next.users[0].id).toBe("u1");
    expect(next.users[0].connected).toBe(true);
    expect(next.currentUserId).toBe("u1");
  });

  it("USER_JOINED does not change currentUserId for another user broadcast", () => {
    const currentUserState = {
      ...initialRoomState,
      currentUserId: "u1",
      users: [{ id: "u1", displayName: "Alice", role: "peer" as const, connected: true }],
    };

    const next = roomReducer(currentUserState, {
      type: "USER_JOINED",
      payload: {
        userId: "u2",
        displayName: "Bob",
        role: "peer",
        mode: "collaboration",
        reconnectToken: "",
        yjsToken: "",
        isImportEnabled: true,
      },
    });

    expect(next.currentUserId).toBe("u1");
    expect(next.users).toHaveLength(2);
  });

  it("handles EXECUTION_RESULT", () => {
    const running = {
      ...initialRoomState,
      executionInProgress: true,
      lastError: "Old error",
    };
    const result = {
      type: "run" as const,
      passed: 2,
      total: 3,
      cases: [],
      userStdout: "hello",
    };
    const next = roomReducer(running, { type: "EXECUTION_RESULT", payload: result });

    expect(next.executionInProgress).toBe(false);
    expect(next.executionResult).toEqual(result);
    expect(next.lastError).toBeNull();
  });

  it("handles EXECUTION_ERROR", () => {
    const running = { ...initialRoomState, executionInProgress: true };
    const next = roomReducer(running, {
      type: "EXECUTION_ERROR",
      payload: { errorType: "timeout" as const, message: "Timeout" },
    });

    expect(next.executionInProgress).toBe(false);
    expect(next.lastError).toBe("Timeout");
  });

  it("handles HINT_CHUNK by appending text", () => {
    const withHint = { ...initialRoomState, streamingHintText: "Use a " };
    const next = roomReducer(withHint, {
      type: "HINT_CHUNK",
      payload: { text: "hash map" },
    });
    expect(next.streamingHintText).toBe("Use a hash map");
    expect(next.isHintStreaming).toBe(true);
  });

  it("handles HINT_DONE", () => {
    const withHint = { ...initialRoomState, streamingHintText: "partial", hintsUsed: 1 };
    const next = roomReducer(withHint, {
      type: "HINT_DONE",
      payload: { fullHint: "Complete hint text", hintsRemaining: 0 },
    });

    expect(next.hintTexts).toEqual(["Complete hint text"]);
    expect(next.streamingHintText).toBe("");
    expect(next.hintsUsed).toBe(2);
    expect(next.isHintStreaming).toBe(false);
  });

  it("handles HINT_DENIED", () => {
    const withPending = {
      ...initialRoomState,
      pendingHintRequest: { requestedBy: "u1", requestedAt: "2024-01-01", requestId: "r1" },
    };
    const next = roomReducer(withPending, { type: "HINT_DENIED" });
    expect(next.pendingHintRequest).toBeNull();
    expect(next.lastError).toBeNull();
  });

  it("handles TESTCASE_ADDED", () => {
    const tc = { input: { n: 5 }, expectedOutput: 10 };
    const next = roomReducer(
      { ...initialRoomState, lastError: "Old error" },
      {
        type: "TESTCASE_ADDED",
        payload: { testCase: tc },
      },
    );
    expect(next.customTestCases).toHaveLength(1);
    expect(next.customTestCases[0]).toEqual(tc);
    expect(next.lastError).toBeNull();
  });

  it("handles TESTCASE_ERROR", () => {
    const next = roomReducer(initialRoomState, {
      type: "TESTCASE_ERROR",
      payload: { message: "Custom test case limit reached." },
    });
    expect(next.lastError).toBe("Custom test case limit reached.");
  });

  it("handles SOLUTION_REVEALED", () => {
    const next = roomReducer(
      { ...initialRoomState, problemId: "p1" },
      {
        type: "SOLUTION_REVEALED",
        payload: { solution: "def solve(): return 42", problemId: "p1" },
      },
    );
    expect(next.solution).toBe("def solve(): return 42");
  });

  it("handles EVENT_REJECTED", () => {
    const next = roomReducer(initialRoomState, {
      type: "EVENT_REJECTED",
      payload: { event: "code:run", reason: "No problem selected." },
    });
    expect(next.lastError).toBe("No problem selected.");
  });

  it.each([
    SocketEvents.INTERVIEWER_USER_MESSAGE,
    SocketEvents.INTERVIEWER_END,
  ])("shows a rejected %s in the interviewer panel and unlocks a pending scorecard", (event) => {
    const waiting = { ...initialRoomState, interviewerPhase: "wrapped" as const };
    const pending = roomReducer(waiting, { type: "SCORECARD_PENDING" });
    const reason = "The room is unavailable right now. Try again shortly.";

    const next = roomReducer(pending, { type: "EVENT_REJECTED", payload: { event, reason } });

    expect(next.scorecardPending).toBe(false);
    expect(next.interviewerError).toBe(reason);
    expect(next.lastError).toBe(reason);
  });

  it("keeps a pending scorecard when a request outside the interviewer is rejected", () => {
    const pending = roomReducer(initialRoomState, { type: "SCORECARD_PENDING" });

    const next = roomReducer(pending, {
      type: "EVENT_REJECTED",
      payload: { event: SocketEvents.CODE_RUN, reason: "No problem selected." },
    });

    expect(next.scorecardPending).toBe(true);
    expect(next.interviewerError).toBeNull();
  });

  it("marks the room closed and shows why", () => {
    expect(initialRoomState.roomClosed).toBe(false);

    const next = roomReducer(initialRoomState, {
      type: "ROOM_CLOSED",
      payload: { reason: "This room has closed." },
    });

    expect(next.roomClosed).toBe(true);
    expect(next.lastError).toBe("This room has closed.");
  });

  it("handles IMPORT_STATUS", () => {
    const next = roomReducer(initialRoomState, {
      type: "IMPORT_STATUS",
      payload: { status: "scraping" as const },
    });
    expect(next.importStatus).toEqual({ status: "scraping" });
  });

  it("PROBLEM_LOADED clears importStatus", () => {
    const importing = {
      ...initialRoomState,
      importStatus: { status: "scraping" as const },
    };
    const payload = {
      problem: {
        id: "p1",
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Arrays & Hashing",
        description: "...",
        constraints: [],
        hasSolution: true,
        timeLimitMs: 5000,
        source: "curated" as const,
        sourceUrl: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
      visibleTestCases: [],
      boilerplate: "class Solution: ...",
      parameterNames: [],
    };
    const next = roomReducer(importing, { type: "PROBLEM_LOADED", payload });
    expect(next.importStatus).toBeNull();
  });

  it("HINT_CHUNK sets isHintStreaming to true", () => {
    const next = roomReducer(initialRoomState, {
      type: "HINT_CHUNK",
      payload: { text: "Consider" },
    });
    expect(next.isHintStreaming).toBe(true);
    expect(next.streamingHintText).toBe("Consider");
  });

  it("HINT_DONE sets isHintStreaming to false and clears pendingHintRequest", () => {
    const streaming = {
      ...initialRoomState,
      isHintStreaming: true,
      streamingHintText: "partial",
      pendingHintRequest: { requestedBy: "u1", requestedAt: "2024-01-01", requestId: "r1" },
    };
    const next = roomReducer(streaming, {
      type: "HINT_DONE",
      payload: { fullHint: "Complete hint", hintsRemaining: 1 },
    });
    expect(next.isHintStreaming).toBe(false);
    expect(next.pendingHintRequest).toBeNull();
  });

  it("HINT_ERROR sets isHintStreaming to false and clears pendingHintRequest", () => {
    const streaming = {
      ...initialRoomState,
      isHintStreaming: true,
      pendingHintRequest: { requestedBy: "u1", requestedAt: "2024-01-01", requestId: "r1" },
    };
    const next = roomReducer(streaming, {
      type: "HINT_ERROR",
      payload: { message: "Failed" },
    });
    expect(next.isHintStreaming).toBe(false);
    expect(next.pendingHintRequest).toBeNull();
  });

  it("HINT_DENIED sets isHintStreaming to false", () => {
    const streaming = { ...initialRoomState, isHintStreaming: true };
    const next = roomReducer(streaming, { type: "HINT_DENIED" });
    expect(next.isHintStreaming).toBe(false);
  });

  it("PROBLEM_LOADED sets isHintStreaming to false", () => {
    const streaming = { ...initialRoomState, isHintStreaming: true };
    const payload = {
      problem: {
        id: "p1",
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Arrays",
        description: "...",
        constraints: [],
        hasSolution: false,
        timeLimitMs: 5000,
        source: "curated" as const,
        sourceUrl: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
      visibleTestCases: [],
      boilerplate: "",
      parameterNames: [],
    };
    const next = roomReducer(streaming, { type: "PROBLEM_LOADED", payload });
    expect(next.isHintStreaming).toBe(false);
  });
});

describe("roomReducer import flag (t21)", () => {
  const join = (isOwn: boolean, isImportEnabled: boolean) => ({
    type: "USER_JOINED" as const,
    payload: {
      userId: isOwn ? "u1" : "u2",
      displayName: isOwn ? "Alice" : "Bob",
      role: "peer" as const,
      mode: "collaboration" as const,
      reconnectToken: isOwn ? "t".repeat(32) : "",
      yjsToken: isOwn ? "t".repeat(32) : "",
      stateVersion: 1,
      isImportEnabled,
    },
  });

  it("starts with import off", () => {
    expect(initialRoomState.isImportEnabled).toBe(false);
  });

  it("takes the flag from this user's own join", () => {
    expect(roomReducer(initialRoomState, join(true, true)).isImportEnabled).toBe(true);
  });

  it("ignores the flag on another user's join", () => {
    const on = roomReducer(initialRoomState, join(true, true));
    expect(roomReducer(on, join(false, false)).isImportEnabled).toBe(true);
  });

  it("turns import off when a later own join says it's off", () => {
    const on = roomReducer(initialRoomState, join(true, true));
    expect(roomReducer(on, join(true, false)).isImportEnabled).toBe(false);
  });
});

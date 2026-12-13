import type { InterviewerMessage, Scorecard } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

function message(overrides?: Partial<InterviewerMessage>): InterviewerMessage {
  return {
    id: "m1",
    role: "interviewer",
    text: "Walk me through your approach.",
    timestamp: new Date().toISOString(),
    authorName: "AI interviewer",
    problemId: "p1",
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
  generatedAt: new Date().toISOString(),
};

describe("interviewer reducer actions", () => {
  it("INTERVIEWER_STATE syncs enabled flag, phase, and transcript", () => {
    const state = roomReducer(initialRoomState, {
      type: "INTERVIEWER_STATE",
      payload: {
        enabled: true,
        phase: "coding",
        interventionsUsed: 2,
        interventionLimit: 12,
        transcript: [message()],
      },
    });

    expect(state.interviewerEnabled).toBe(true);
    expect(state.interviewerPhase).toBe("coding");
    expect(state.interviewerTranscript).toHaveLength(1);
  });

  it("INTERVIEWER_MESSAGE appends and counts unread for interviewer messages", () => {
    let state = roomReducer(initialRoomState, {
      type: "INTERVIEWER_MESSAGE",
      payload: message(),
    });
    state = roomReducer(state, {
      type: "INTERVIEWER_MESSAGE",
      payload: message({ id: "m2", role: "user", text: "Hash map." }),
    });

    expect(state.interviewerTranscript).toHaveLength(2);
    expect(state.interviewerUnread).toBe(1); // only the interviewer message counts
  });

  it("INTERVIEWER_MESSAGE deduplicates by id", () => {
    let state = roomReducer(initialRoomState, {
      type: "INTERVIEWER_MESSAGE",
      payload: message(),
    });
    state = roomReducer(state, { type: "INTERVIEWER_MESSAGE", payload: message() });

    expect(state.interviewerTranscript).toHaveLength(1);
    expect(state.interviewerUnread).toBe(1);
  });

  it("INTERVIEWER_MARK_READ clears unread", () => {
    let state = roomReducer(initialRoomState, {
      type: "INTERVIEWER_MESSAGE",
      payload: message(),
    });
    state = roomReducer(state, { type: "INTERVIEWER_MARK_READ" });

    expect(state.interviewerUnread).toBe(0);
  });

  it("scorecard lifecycle: pending, ready, dismiss", () => {
    let state = roomReducer(initialRoomState, { type: "SCORECARD_PENDING" });
    expect(state.scorecardPending).toBe(true);

    state = roomReducer(state, { type: "SCORECARD_READY", payload: scorecard });
    expect(state.scorecard?.problemTitle).toBe("Two Sum");
    expect(state.scorecardPending).toBe(false);

    state = roomReducer(state, { type: "SCORECARD_DISMISS" });
    expect(state.scorecard).toBeNull();
  });

  it("SCORECARD_READY sent twice keeps 1 scorecard", () => {
    let state = roomReducer(initialRoomState, { type: "SCORECARD_PENDING" });
    state = roomReducer(state, { type: "SCORECARD_READY", payload: scorecard });
    const once = state;

    state = roomReducer(state, { type: "SCORECARD_READY", payload: { ...scorecard } });

    expect(state).toEqual(once);
  });

  it("SCORECARD_READY sent again doesn't reopen a dismissed scorecard", () => {
    let state = roomReducer(initialRoomState, { type: "SCORECARD_READY", payload: scorecard });
    state = roomReducer(state, { type: "SCORECARD_DISMISS" });

    state = roomReducer(state, { type: "SCORECARD_READY", payload: { ...scorecard } });
    expect(state.scorecard).toBeNull();

    const next = { ...scorecard, generatedAt: "2026-02-01T00:00:00.000Z" };
    state = roomReducer(state, { type: "SCORECARD_READY", payload: next });
    expect(state.scorecard?.generatedAt).toBe(next.generatedAt);
  });

  it("INTERVIEWER_ERROR clears a pending scorecard", () => {
    let state = roomReducer(initialRoomState, { type: "SCORECARD_PENDING" });

    state = roomReducer(state, {
      type: "INTERVIEWER_ERROR",
      payload: { message: "Scorecard generation failed." },
    });

    expect(state.scorecardPending).toBe(false);
  });

  it("INTERVIEWER_STATE clears a pending scorecard unless the session is wrapped", () => {
    const pending = roomReducer(initialRoomState, { type: "SCORECARD_PENDING" });
    const stateIn = (phase: "wrapped" | "coding", enabled = true) =>
      roomReducer(pending, {
        type: "INTERVIEWER_STATE",
        payload: { enabled, phase, interventionsUsed: 0, interventionLimit: 12, transcript: [] },
      });

    expect(stateIn("wrapped").scorecardPending).toBe(true);
    expect(stateIn("coding").scorecardPending).toBe(false);
  });

  it("INTERVIEWER_ERROR stores the error without touching the transcript", () => {
    const state = roomReducer(initialRoomState, {
      type: "INTERVIEWER_ERROR",
      payload: { message: "The AI interviewer is disabled on this server." },
    });

    expect(state.interviewerError).toContain("disabled");
    expect(state.interviewerTranscript).toHaveLength(0);
  });
});

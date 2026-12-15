import type {
  InterviewerHistoryPayload,
  InterviewerMessage,
  RoomState,
  Scorecard,
} from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { joinedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// d04-interviewer-rejoin on the client: AC-M5a, AC-M5d, AC-M5f, AC-M5g and AC-XD8 with R-13 and
// R-22. The join's `interviewer:history` fills the chat, the phase and the last scorecard with
// no notice, no unread count and no open dialog.

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

function message(id: string, overrides: Partial<InterviewerMessage> = {}): InterviewerMessage {
  return {
    id,
    role: "interviewer",
    text: `Message ${id}`,
    timestamp: "2026-01-01T00:00:00.000Z",
    authorName: "AI interviewer",
    problemId: "p1",
    ...overrides,
  };
}

function scorecard(generatedAt = "2026-01-01T00:21:00.000Z"): Scorecard {
  return {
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
    generatedAt,
  };
}

function history(
  stateVersion: number,
  overrides: Partial<InterviewerHistoryPayload> = {},
): InterviewerHistoryPayload {
  return {
    phase: "coding",
    transcript: [message("m1"), message("m2", { role: "user", authorName: "Bob" })],
    lastScorecard: null,
    stateVersion,
    ...overrides,
  };
}

const AI_ON: Partial<RoomState> = { interviewerEnabled: true };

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
  /** This page's own join, then the join's room state, as the server sends them. */
  const join = (version: number, sync: Partial<RoomState> = AI_ON) => {
    handlers.onUserJoined(joinedAt(version, true));
    handlers.onRoomSync(syncAt(version, sync));
  };
  return { handlers, notify, join, state: () => state };
}

describe("AC-M5a, AC-M5f: the join's history", () => {
  it("shows the earlier messages and offers the last scorecard without opening it", () => {
    const { handlers, join, state } = setup();
    join(3);

    handlers.onInterviewerHistory(history(3, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(state().latestScorecard).toEqual(scorecard());
    expect(state().scorecard).toBeNull();
  });

  it("raises no unread count and makes no notice (AC-M5d, R-22)", () => {
    const { handlers, notify, join, state } = setup();
    join(3);

    handlers.onInterviewerHistory(history(3));

    expect(state().interviewerUnread).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("is dropped when it doesn't match the shared schema", () => {
    const { handlers, join, state } = setup();
    join(3);

    const phaseBefore = state().interviewerPhase;

    handlers.onInterviewerHistory({
      phase: "paused",
      transcript: [message("m1")],
      lastScorecard: null,
    });

    expect(state().interviewerTranscript).toEqual([]);
    expect(state().interviewerPhase).toBe(phaseBefore);
  });
});

describe("AC-M5d: replay order", () => {
  it("keeps a live scorecard when delayed join history brings back an earlier one", () => {
    const { handlers, join, state } = setup();
    join(3);
    const latest = scorecard("2026-01-01T00:30:00.000Z");
    handlers.onScorecardReady(latest);

    handlers.onInterviewerHistory(history(3, { lastScorecard: scorecard() }));

    expect(state().latestScorecard).toEqual(latest);
    expect(state().scorecard).toEqual(latest);
    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("keeps a live message that came after the join and shows no message twice", () => {
    const { handlers, join, state } = setup();
    join(3);
    handlers.onInterviewerMessage(message("m2", { role: "user", authorName: "Bob" }));
    handlers.onInterviewerMessage(message("m3"));

    handlers.onInterviewerHistory(history(3));

    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("doesn't apply a replay older than the room state that last turned the AI on or off", () => {
    const { handlers, join, state } = setup();
    join(3);
    handlers.onRoomSync(syncAt(5, { interviewerEnabled: true }));
    handlers.onRoomSync(syncAt(6, { interviewerEnabled: false }));
    handlers.onRoomSync(syncAt(7, { interviewerEnabled: true }));

    handlers.onInterviewerHistory(history(4, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript).toEqual([]);
    expect(state().latestScorecard).toBeNull();
  });

  it("applies a replay older than a newer room state that left the AI on", () => {
    const { handlers, join, state } = setup();
    join(3);
    // A hint request or a target change while the server loads the join's problem.
    handlers.onRoomSync(syncAt(4, { interviewerEnabled: true, hintsUsed: 1 }));

    handlers.onInterviewerHistory(history(3, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(state().latestScorecard).toEqual(scorecard());
  });

  it("doesn't apply a replay older than a versioned interviewer state that turned the AI off", () => {
    const { handlers, join, state } = setup();
    join(3);
    handlers.onInterviewerState({
      enabled: false,
      phase: "awaiting_approach",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      stateVersion: 5,
    });

    handlers.onInterviewerHistory(history(4, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript).toEqual([]);
    expect(state().latestScorecard).toBeNull();
  });

  it("applies nothing while the AI is off (AC-M5c)", () => {
    const { handlers, join, state } = setup();
    join(3, { interviewerEnabled: false });

    handlers.onInterviewerHistory(history(3, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript).toEqual([]);
    expect(state().latestScorecard).toBeNull();
  });

  it("keeps the phase of an interviewer state that arrived after the join", () => {
    const { handlers, join, state } = setup();
    join(3);
    handlers.onInterviewerState({
      enabled: true,
      phase: "coding",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
    });

    handlers.onInterviewerHistory(history(3, { phase: "awaiting_approach" }));

    expect(state().interviewerPhase).toBe("coding");
  });
});

describe("AC-XD8: the phase after a reload", () => {
  it.each([
    "awaiting_approach",
    "coding",
    "wrapped",
  ] as const)("shows the server's phase %s", (phase) => {
    const { handlers, join, state } = setup();
    join(3);

    handlers.onInterviewerHistory(history(3, { phase }));

    expect(state().interviewerPhase).toBe(phase);
  });

  it("reads as the switch window, so the header offers no End (AC-XF1b)", () => {
    const { handlers, join, state } = setup();
    // The next session hasn't saved: not ended, no scorecard pending, the stored phase wrapped.
    join(3, {
      interviewerEnabled: true,
      isInterviewerSessionEnded: false,
      isScorecardPending: false,
    });

    handlers.onInterviewerHistory(history(3, { phase: "wrapped" }));

    expect(state().interviewerPhase).toBe("wrapped");
    expect(state().isAiSessionOpenInSync).toBe(true);
  });
});

describe("AC-M5g: a reconnect without a reload", () => {
  /** A page with a chat and an open scorecard from the session before a Turn off and Start. */
  function pageWithOldSession() {
    const room = setup();
    room.join(3);
    room.handlers.onInterviewerHistory(history(3));
    room.handlers.onScorecardReady(scorecard());
    expect(room.state().scorecard).not.toBeNull();
    return room;
  }

  it("drops the old chat and closes the scorecard before the new runner's first save", () => {
    const { join, state } = pageWithOldSession();

    // The server sends no history: its stored state is from before the Turn off.
    join(9);

    expect(state().interviewerTranscript).toEqual([]);
    expect(state().scorecard).toBeNull();
    expect(state().latestScorecard).toBeNull();
  });

  it("shows only the new session's chat after the new runner's first save", () => {
    const { handlers, join, state } = pageWithOldSession();

    join(9);
    handlers.onInterviewerHistory(history(9, { transcript: [message("new")] }));

    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["new"]);
    expect(state().latestScorecard).toBeNull();
    expect(state().scorecard).toBeNull();
  });

  it("brings the room's last scorecard back after an ordinary reconnect", () => {
    const { handlers, join, state } = pageWithOldSession();

    join(9);
    handlers.onInterviewerHistory(history(9, { lastScorecard: scorecard() }));

    expect(state().interviewerTranscript.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(state().latestScorecard).toEqual(scorecard());
    expect(state().scorecard).toBeNull();
  });
});

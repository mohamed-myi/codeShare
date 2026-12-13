import type { Scorecard } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun live-test-fixes task f03-ai-panel-controls, AC-M20b at the room
// reducer: an applied versioned state with the AI off, from interviewer:state or from room
// state, drops the stored scorecard and an open scorecard. A runner's unversioned state can't
// turn the AI off, so it keeps them.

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
  generatedAt: "2026-01-01T00:21:00.000Z",
};

/** The AI is on, its session wrapped, and a scorecard arrived; `open` keeps its dialog up. */
function withScorecard(open: boolean): ClientRoomState {
  let state = roomReducer(initialRoomState, {
    type: "INTERVIEWER_STATE",
    payload: {
      enabled: true,
      phase: "wrapped",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      stateVersion: 4,
    },
  });
  state = roomReducer(state, { type: "SCORECARD_READY", payload: scorecard });
  if (!open) state = roomReducer(state, { type: "SCORECARD_DISMISS" });
  return state;
}

function interviewerState(enabled: boolean, isUnversioned = false) {
  return {
    type: "INTERVIEWER_STATE" as const,
    payload: {
      enabled,
      phase: "coding" as const,
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      ...(isUnversioned ? {} : { stateVersion: 5 }),
    },
    isUnversioned,
  };
}

describe("AC-M20b: the reducer keeps no scorecard while the AI is off", () => {
  it.each([
    true,
    false,
  ])("drops the scorecard on a versioned interviewer:state with the AI off (dialog open: %s)", (open) => {
    // A versioned state with the AI still on keeps it.
    const stillOn = roomReducer(withScorecard(open), interviewerState(true));
    expect(stillOn.latestScorecard).toEqual(scorecard);

    const state = roomReducer(stillOn, interviewerState(false));

    expect(state.interviewerEnabled).toBe(false);
    expect(state.latestScorecard).toBeNull();
    expect(state.scorecard).toBeNull();
  });

  it.each([
    true,
    false,
  ])("drops the scorecard on a room state with the AI off (dialog open: %s)", (open) => {
    // A room state with the AI still on keeps it.
    const stillOn = roomReducer(withScorecard(open), {
      type: "ROOM_SYNC",
      payload: syncAt(6, { interviewerEnabled: true, isInterviewerSessionEnded: true }),
    });
    expect(stillOn.latestScorecard).toEqual(scorecard);
    expect(stillOn.scorecard).toEqual(open ? scorecard : null);

    const state = roomReducer(stillOn, {
      type: "ROOM_SYNC",
      payload: syncAt(7, { interviewerEnabled: false }),
    });

    expect(state.interviewerEnabled).toBe(false);
    expect(state.latestScorecard).toBeNull();
    expect(state.scorecard).toBeNull();
  });

  it("drops it only on an applied off state: not on a runner's unversioned state, nor a skipped field", () => {
    // A runner's unversioned state can't turn the AI off, so it keeps the scorecard.
    let state = roomReducer(withScorecard(false), interviewerState(false, true));
    expect(state.interviewerEnabled).toBe(true);
    expect(state.latestScorecard).toEqual(scorecard);

    // A newer event already set the AI flag, so this room state's off value doesn't apply.
    state = roomReducer(state, {
      type: "ROOM_SYNC",
      payload: syncAt(6, { interviewerEnabled: false }),
      skipped: ["interviewerEnabled"],
    });
    expect(state.interviewerEnabled).toBe(true);
    expect(state.latestScorecard).toEqual(scorecard);

    // The applied versioned off state drops it.
    state = roomReducer(state, interviewerState(false));
    expect(state.latestScorecard).toBeNull();
  });

  it("doesn't bring the old scorecard back when the AI comes on again", () => {
    let state = roomReducer(withScorecard(false), interviewerState(false));
    state = roomReducer(state, interviewerState(true));
    state = roomReducer(state, { type: "SCORECARD_VIEW" });

    expect(state.latestScorecard).toBeNull();
    expect(state.scorecard).toBeNull();
  });
});

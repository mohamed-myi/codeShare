import { describe, expect, it } from "vitest";
import { armedSession, sessionToRun } from "../agentSession.js";
import {
  generatedScorecard,
  OTHER_PROBLEM_ID,
  PROBLEM_ID,
  storedState,
} from "./interviewerFixtures.js";

// AC-M5g: the last scorecard stays stored when a later AI session starts in the room.

describe("the last scorecard across sessions", () => {
  const last = generatedScorecard("Kept.").scorecard;

  it("carries into the next session after End and a problem switch", () => {
    const ended = storedState({
      sessionId: "ended",
      armedProblemId: PROBLEM_ID,
      scorecard: { step: "announced" },
      lastScorecard: last,
    });

    const next = sessionToRun(ended, { sessionId: "next", endedProblemId: PROBLEM_ID });

    expect(next?.lastScorecard).toEqual(last);
    expect(next?.scorecard).toEqual({ step: "none" });
  });

  it("carries into a session armed for another problem", () => {
    const previous = storedState({ lastScorecard: last });

    expect(armedSession(previous, OTHER_PROBLEM_ID, 5_000).lastScorecard).toEqual(last);
  });

  it("isn't taken by a session that doesn't follow the stored one", () => {
    const stored = storedState({ sessionId: "old", lastScorecard: last });

    expect(sessionToRun(stored, { sessionId: "new", endedProblemId: null })).toBeNull();
  });
});

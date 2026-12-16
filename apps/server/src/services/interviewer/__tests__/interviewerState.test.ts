import { INTERVIEWER_AUTHOR_NAME } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import {
  decodeInterviewerState,
  encodeInterviewerState,
  INTERVIEWER_STATE_MAX_BYTES,
  InterviewerStateInvalidError,
} from "../interviewerState.js";
import {
  generatedScorecard,
  largestLegalState,
  message,
  PROBLEM_ID,
  storedState,
} from "./interviewerFixtures.js";

function encodedWith(change: (json: Record<string, unknown>) => void): string {
  const json = JSON.parse(encodeInterviewerState(storedState())) as Record<string, unknown>;
  change(json);
  return JSON.stringify(json);
}

describe("interviewer state encoding", () => {
  it("round trips a state", () => {
    const state = storedState();

    expect(decodeInterviewerState(encodeInterviewerState(state))).toEqual(state);
  });

  it("round trips a scorecard that wasn't announced yet", () => {
    const state = storedState({ phase: "wrapped", scorecard: generatedScorecard() });

    expect(decodeInterviewerState(encodeInterviewerState(state))).toEqual(state);
  });

  it("round trips the last scorecard", () => {
    const state = storedState({ lastScorecard: generatedScorecard().scorecard });

    expect(decodeInterviewerState(encodeInterviewerState(state))).toEqual(state);
  });

  it("loads a state stored before the last scorecard was kept, with none", () => {
    const raw = encodedWith((json) => {
      delete json.lastScorecard;
    });

    expect(decodeInterviewerState(raw).lastScorecard).toBeNull();
  });

  it("drops a stored last scorecard that no longer parses and still loads the state", () => {
    const raw = encodedWith((json) => {
      json.lastScorecard = { summary: 42 };
    });

    const state = decodeInterviewerState(raw);
    expect(state.lastScorecard).toBeNull();
    expect(state.transcript).toEqual(storedState().transcript);
  });

  it("accepts fields from a newer release", () => {
    const raw = encodedWith((json) => {
      json.futureField = { nested: true };
    });

    expect(decodeInterviewerState(raw).transcript).toEqual(storedState().transcript);
  });

  it("keeps a state at every size limit under the cap", () => {
    const raw = encodeInterviewerState(largestLegalState());

    expect(Buffer.byteLength(raw)).toBeLessThan(INTERVIEWER_STATE_MAX_BYTES);
    expect(decodeInterviewerState(raw).transcript).toHaveLength(200);
  });

  it.each<[string, (json: Record<string, unknown>) => void]>([
    ["an unknown phase", (json) => (json.phase = "paused")],
    ["a negative counter", (json) => ((json.history as { runAttempts: number }).runAttempts = -1)],
    [
      "a message with an unknown role",
      (json) => (json.transcript = [{ ...message(1), role: "x" }]),
    ],
    ["a message without an id", (json) => (json.transcript = [{ ...message(1), id: "" }])],
    ["a transcript past the limit", (json) => (json.transcript = Array(201).fill(message(1)))],
    ["a missing transcript", (json) => delete json.transcript],
    ["an unknown scorecard step", (json) => (json.scorecard = { step: "half" })],
    ["a generated step without its scorecard", (json) => (json.scorecard = { step: "generated" })],
    [
      "a scorecard with a score out of range",
      (json) => {
        const scorecard = generatedScorecard();
        scorecard.scorecard.complexity.score = 9;
        json.scorecard = scorecard;
      },
    ],
    ...(["edits", "lastEditAt", "charsSinceLastAnalysis", "scorecard"] as const).map(
      (field): [string, (json: Record<string, unknown>) => void] => [
        `a state without ${field}`,
        (json) => delete json[field],
      ],
    ),
  ])("rejects %s", (_label, corrupt) => {
    expect(() => decodeInterviewerState(encodedWith(corrupt))).toThrow(
      InterviewerStateInvalidError,
    );
  });

  it("gives messages stored before authors and problems were kept a default author and the armed problem", () => {
    const raw = encodedWith((json) => {
      for (const stored of json.transcript as Array<Record<string, unknown>>) {
        delete stored.authorName;
        delete stored.problemId;
      }
    });

    const [ai, user] = decodeInterviewerState(raw).transcript;

    expect(ai).toMatchObject({ role: "interviewer", authorName: INTERVIEWER_AUTHOR_NAME });
    expect(user?.role).toBe("user");
    expect(user?.authorName).toMatch(/\S/);
    expect(user?.authorName).not.toBe(INTERVIEWER_AUTHOR_NAME);
    expect(ai?.problemId).toBe(PROBLEM_ID);
    expect(user?.problemId).toBe(PROBLEM_ID);
  });

  it("keeps each stored message's own author and problem", () => {
    const raw = encodedWith((json) => {
      const [first] = json.transcript as Array<Record<string, unknown>>;
      if (first) first.problemId = "other-problem";
    });

    const [first, second] = decodeInterviewerState(raw).transcript;

    expect(first?.problemId).toBe("other-problem");
    expect(second).toMatchObject({ authorName: "Cam", problemId: PROBLEM_ID });
  });

  it("keeps an old message that has no problem to give it under legacy (AC-NF2)", () => {
    const raw = encodedWith((json) => {
      json.armedProblemId = null;
      const [first] = json.transcript as Array<Record<string, unknown>>;
      if (first) delete first.problemId;
    });

    const transcript = decodeInterviewerState(raw).transcript;

    expect(transcript).toHaveLength(2);
    expect(transcript[0]?.problemId).toBe("legacy");
    expect(transcript[1]?.problemId).toBe(PROBLEM_ID);
  });

  it("rejects a stored message with an empty author name", () => {
    const raw = encodedWith((json) => {
      const [first] = json.transcript as Array<Record<string, unknown>>;
      if (first) first.authorName = " ";
    });

    expect(() => decodeInterviewerState(raw)).toThrow(InterviewerStateInvalidError);
  });

  it("rejects text that isn't JSON", () => {
    expect(() => decodeInterviewerState("{not json")).toThrow(InterviewerStateInvalidError);
  });

  it("rejects stored text over the cap before parsing it", () => {
    const raw = `"${"a".repeat(INTERVIEWER_STATE_MAX_BYTES)}"`;

    expect(() => decodeInterviewerState(raw)).toThrow(
      expect.objectContaining({ reason: "too_large" }),
    );
  });

  it("refuses to encode a state over the cap", () => {
    const huge = storedState({
      transcript: Array.from({ length: 200 }, (_, index) => message(index, "\u0001".repeat(5_000))),
    });

    expect(() => encodeInterviewerState(huge)).toThrow(
      expect.objectContaining({ reason: "too_large" }),
    );
  });
});

import { describe, expect, it } from "vitest";
import { INTERVIEWER_LIMITS } from "../constants.js";
import { ExecutionErrorType } from "../enums.js";
import type { ExecutionError, InterviewerMessage, InterviewerStatePayload } from "../types.js";
import { executionErrorSchema, interviewerStatePayloadSchema } from "../validation.js";

const message: InterviewerMessage = {
  id: "m1",
  role: "user",
  text: "I'd use a hash map.",
  timestamp: "2026-12-12T08:00:00.000Z",
  authorName: "Ada",
  problemId: "p1",
};

const state: InterviewerStatePayload = {
  enabled: true,
  phase: "coding",
  interventionsUsed: 2,
  interventionLimit: INTERVIEWER_LIMITS.MAX_INTERVENTIONS_PER_SESSION,
  transcript: [message],
  stateVersion: 4,
};

describe("interviewerStatePayloadSchema", () => {
  it("accepts a state whose messages carry author and problem", () => {
    const parsed = interviewerStatePayloadSchema.safeParse(state);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.transcript[0]?.authorName).toBe("Ada");
      expect(parsed.data.transcript[0]?.problemId).toBe("p1");
    }
  });

  it("accepts a state without stateVersion", () => {
    const { stateVersion: _omit, ...rest } = state;
    expect(interviewerStatePayloadSchema.safeParse(rest).success).toBe(true);
  });

  it("rejects a transcript message without an author", () => {
    const { authorName: _omit, ...noAuthor } = message;
    expect(
      interviewerStatePayloadSchema.safeParse({ ...state, transcript: [noAuthor] }).success,
    ).toBe(false);
  });

  it("rejects a transcript message without a problem", () => {
    const { problemId: _omit, ...noProblem } = message;
    expect(
      interviewerStatePayloadSchema.safeParse({ ...state, transcript: [noProblem] }).success,
    ).toBe(false);
  });

  it("rejects an unknown phase", () => {
    expect(interviewerStatePayloadSchema.safeParse({ ...state, phase: "done" }).success).toBe(
      false,
    );
  });

  it("rejects negative counts", () => {
    expect(
      interviewerStatePayloadSchema.safeParse({ ...state, interventionsUsed: -1 }).success,
    ).toBe(false);
    expect(
      interviewerStatePayloadSchema.safeParse({ ...state, interventionLimit: -1 }).success,
    ).toBe(false);
  });

  it("accepts a transcript at the limit and rejects one over it", () => {
    const max = INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES;
    const full = Array.from({ length: max }, (_, i) => ({ ...message, id: `m${i}` }));
    expect(interviewerStatePayloadSchema.safeParse({ ...state, transcript: full }).success).toBe(
      true,
    );
    const over = [...full, { ...message, id: "extra" }];
    expect(interviewerStatePayloadSchema.safeParse({ ...state, transcript: over }).success).toBe(
      false,
    );
  });
});

describe("executionErrorSchema", () => {
  const runnerError: ExecutionError = {
    errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
    message: "The code runner is unavailable.",
  };

  it("accepts every error type the server sends", () => {
    for (const errorType of Object.values(ExecutionErrorType)) {
      expect(executionErrorSchema.safeParse({ ...runnerError, errorType }).success).toBe(true);
    }
  });

  it("accepts the optional run flag and state version", () => {
    const parsed = executionErrorSchema.safeParse({
      ...runnerError,
      isRunStillActive: true,
      stateVersion: 3,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects error types that were removed", () => {
    for (const errorType of ["api_timeout", "parse_error"]) {
      expect(executionErrorSchema.safeParse({ ...runnerError, errorType }).success).toBe(false);
    }
  });

  it("rejects a missing message", () => {
    expect(
      executionErrorSchema.safeParse({ errorType: ExecutionErrorType.RUNNER_UNAVAILABLE }).success,
    ).toBe(false);
  });

  it("rejects a negative state version", () => {
    expect(executionErrorSchema.safeParse({ ...runnerError, stateVersion: -1 }).success).toBe(
      false,
    );
  });
});

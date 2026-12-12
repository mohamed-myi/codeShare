import { describe, expect, it } from "vitest";
import { INTERVIEWER_LIMITS } from "../constants.js";
import { SocketEvents } from "../events.js";
import type { InterviewerMessage, Scorecard } from "../types.js";
import {
  interventionResponseSchema,
  interviewerUserMessageSchema,
  scorecardLLMSchema,
  scorecardSchema,
} from "../validation.js";

describe("interviewer socket events", () => {
  it("defines all interviewer event names", () => {
    expect(SocketEvents.INTERVIEWER_TOGGLE).toBe("interviewer:toggle");
    expect(SocketEvents.INTERVIEWER_STATE).toBe("interviewer:state");
    expect(SocketEvents.INTERVIEWER_USER_MESSAGE).toBe("interviewer:user:message");
    expect(SocketEvents.INTERVIEWER_MESSAGE).toBe("interviewer:message");
    expect(SocketEvents.INTERVIEWER_END).toBe("interviewer:end");
    expect(SocketEvents.INTERVIEWER_ERROR).toBe("interviewer:error");
    expect(SocketEvents.SCORECARD_PENDING).toBe("scorecard:pending");
    expect(SocketEvents.SCORECARD_READY).toBe("scorecard:ready");
  });
});

describe("interviewer limits", () => {
  it("exposes intervention budget constants", () => {
    expect(INTERVIEWER_LIMITS.MAX_INTERVENTIONS_PER_SESSION).toBeGreaterThan(0);
    expect(INTERVIEWER_LIMITS.COOLDOWN_MS).toBeGreaterThan(0);
    expect(INTERVIEWER_LIMITS.MAX_USER_MESSAGE_CHARS).toBeGreaterThan(0);
    expect(INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES).toBeGreaterThan(0);
  });
});

describe("interviewerUserMessageSchema", () => {
  it("accepts a plain text message", () => {
    const result = interviewerUserMessageSchema.safeParse({ text: "I plan to use a hash map" });
    expect(result.success).toBe(true);
  });

  it("trims whitespace and rejects empty messages", () => {
    expect(interviewerUserMessageSchema.safeParse({ text: "   " }).success).toBe(false);
    expect(interviewerUserMessageSchema.safeParse({ text: "" }).success).toBe(false);
  });

  it("rejects messages over the character limit", () => {
    const text = "a".repeat(INTERVIEWER_LIMITS.MAX_USER_MESSAGE_CHARS + 1);
    expect(interviewerUserMessageSchema.safeParse({ text }).success).toBe(false);
  });
});

describe("interventionResponseSchema", () => {
  it("accepts an ask action with message and lineRef", () => {
    const result = interventionResponseSchema.safeParse({
      action: "ask",
      message: "What is the time complexity of the nested loop?",
      lineRef: 14,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a none action without message", () => {
    const result = interventionResponseSchema.safeParse({ action: "none", message: "" });
    expect(result.success).toBe(true);
  });

  it("accepts null lineRef (LLM json_schema outputs null, not undefined)", () => {
    const result = interventionResponseSchema.safeParse({
      action: "nudge",
      message: "Try walking through an example input.",
      lineRef: null,
    });
    expect(result.success).toBe(true);
  });

  it("rejects unknown actions", () => {
    expect(
      interventionResponseSchema.safeParse({ action: "solve", message: "here is code" }).success,
    ).toBe(false);
  });

  it("rejects non-positive lineRef", () => {
    expect(
      interventionResponseSchema.safeParse({ action: "ask", message: "x", lineRef: 0 }).success,
    ).toBe(false);
  });
});

describe("scorecard schemas", () => {
  const llmPortion = {
    complexity: { score: 3, evidence: ["Identified O(n) after prompting"] },
    codeQuality: { score: 4, evidence: ["Clear naming", "Early returns"] },
    edgeCases: { score: 2, evidence: ["Missed empty input case"] },
    communication: { score: 3, evidence: ["Explained approach before coding"] },
    summary: "Solid solve with room to grow on edge cases.",
    strengths: ["Clean code"],
    improvements: ["Enumerate edge cases before running"],
  };

  it("validates the LLM-scored portion", () => {
    expect(scorecardLLMSchema.safeParse(llmPortion).success).toBe(true);
  });

  it("rejects scores outside 1-4", () => {
    const bad = { ...llmPortion, complexity: { score: 5, evidence: [] } };
    expect(scorecardLLMSchema.safeParse(bad).success).toBe(false);
  });

  it("validates a full scorecard including deterministic correctness", () => {
    const scorecard: Scorecard = {
      ...llmPortion,
      correctness: {
        score: 4,
        passed: 10,
        total: 10,
        runAttempts: 3,
        submitAttempts: 1,
        customTestsAdded: 2,
      },
      problemTitle: "Two Sum",
      durationMs: 900_000,
      generatedAt: new Date().toISOString(),
    };
    expect(scorecardSchema.safeParse(scorecard).success).toBe(true);
  });
});

describe("InterviewerMessage type shape", () => {
  it("supports interviewer and user roles with optional lineRef", () => {
    const msg: InterviewerMessage = {
      id: "m1",
      role: "interviewer",
      text: "Walk me through your approach.",
      timestamp: new Date().toISOString(),
      authorName: "AI interviewer",
      problemId: "p1",
    };
    const reply: InterviewerMessage = {
      id: "m2",
      role: "user",
      text: "Hash map for O(1) lookups.",
      timestamp: new Date().toISOString(),
      authorName: "Cam",
      problemId: "p1",
    };
    expect(msg.role).toBe("interviewer");
    expect(reply.lineRef).toBeUndefined();
  });
});

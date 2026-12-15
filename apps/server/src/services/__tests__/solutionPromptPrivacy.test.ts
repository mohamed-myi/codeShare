import type { Problem } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { hintService } from "../HintService.js";
import { buildInterventionMessages, buildScorecardMessages } from "../interviewer/prompts.js";

// d01-solution-privacy: the hint, interviewer and scorecard prompts use only the title,
// description and constraints, never problem.solution (R-21). A guard for the design rule.

const SECRET = "SECRET-DELTA-0b7e: use a hash map of complements.";

const problem: Problem = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Given an array of integers, return the indices of 2 that add up to target.",
  constraints: ["2 <= nums.length <= 10^4"],
  solution: SECRET,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

function promptText(messages: Array<{ content: string }>): string {
  return messages.map((message) => message.content).join("\n");
}

describe("AI prompts never include the stored solution (R-21)", () => {
  it("leaves it out of the hint prompt, even when the whole problem is passed in", () => {
    const messages = hintService.buildLLMMessages(
      {
        ...problem,
        currentCode: "def twoSum(nums, target):\n    pass",
        hintLevel: 3,
        previousHints: ["Think about lookups."],
        lastFailure: "Expected [0, 1], got None",
      },
      12_000,
    );

    const text = promptText(messages);
    expect(text).toContain(problem.description);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("SECRET-DELTA-0b7e");
  });

  it("leaves it out of every interviewer intervention prompt", () => {
    for (const trigger of [
      "session_start",
      "approach_reply",
      "milestone",
      "idle_stall",
      "execution_failed",
      "user_message",
      "churn",
      "premature_coding",
      "solved",
    ] as const) {
      const messages = buildInterventionMessages({
        problem,
        code: "def twoSum(nums, target):\n    pass",
        transcript: [],
        trigger,
        elapsedMs: 60_000,
        lastExecutionSummary: "1 of 3 passed",
      });

      const text = promptText(messages);
      expect(text).toContain(problem.title);
      expect(text).not.toContain("SECRET-DELTA-0b7e");
    }
  });

  it("leaves it out of the scorecard prompt", () => {
    const messages = buildScorecardMessages({
      problem,
      code: "def twoSum(nums, target):\n    return [0, 1]",
      transcript: [],
      executionSummary: "3 of 3 passed",
    });

    const text = promptText(messages);
    expect(text).toContain(problem.title);
    expect(text).not.toContain("SECRET-DELTA-0b7e");
  });
});

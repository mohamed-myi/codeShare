import type { Problem } from "@codeshare/shared";
import { scorecardSchema } from "@codeshare/shared";
import { describe, expect, it, vi } from "vitest";
import {
  computeCorrectness,
  type ExecutionHistory,
  generateScorecard,
  summarizeExecutionHistory,
} from "../ScorecardService.js";
import { message } from "./interviewerFixtures.js";

function history(overrides: Partial<ExecutionHistory>): ExecutionHistory {
  return {
    runAttempts: 0,
    submitAttempts: 0,
    bestPassed: 0,
    bestTotal: 0,
    solved: false,
    customTestsAdded: 0,
    ...overrides,
  };
}

const problem: Problem = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "arrays",
  description: "Find two numbers that add to target.",
  constraints: ["2 <= nums.length"],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("computeCorrectness", () => {
  it("scores 4 for a clean solve within two submissions", () => {
    const result = computeCorrectness(
      history({ solved: true, submitAttempts: 1, bestPassed: 10, bestTotal: 10 }),
    );
    expect(result.score).toBe(4);
  });

  it("scores 3 for an eventual solve", () => {
    const result = computeCorrectness(
      history({ solved: true, submitAttempts: 5, bestPassed: 10, bestTotal: 10 }),
    );
    expect(result.score).toBe(3);
  });

  it("scores 2 for a majority-passing partial solution", () => {
    const result = computeCorrectness(history({ bestPassed: 7, bestTotal: 10 }));
    expect(result.score).toBe(2);
  });

  it("scores 1 when little or nothing passed", () => {
    expect(computeCorrectness(history({ bestPassed: 0, bestTotal: 10 })).score).toBe(1);
    expect(computeCorrectness(history({})).score).toBe(1);
  });
});

describe("summarizeExecutionHistory", () => {
  it("describes a solved session", () => {
    const summary = summarizeExecutionHistory(
      history({ solved: true, runAttempts: 3, submitAttempts: 1, customTestsAdded: 2 }),
    );
    expect(summary).toContain("Solved");
    expect(summary).toContain("Run attempts: 3");
    expect(summary).toContain("Custom test cases added by candidate: 2");
  });
});

describe("generateScorecard", () => {
  const llmPayload = {
    complexity: { score: 3, evidence: ["Stated O(n)"] },
    codeQuality: { score: 4, evidence: ["Clear naming"] },
    edgeCases: { score: 2, evidence: ["Missed empty input"] },
    communication: { score: 3, evidence: ["Explained approach"] },
    summary: "Good solve.",
    strengths: ["Clean code"],
    improvements: ["Edge cases"],
  };

  it("combines deterministic correctness with validated LLM scores", async () => {
    const complete = vi.fn().mockResolvedValue(JSON.stringify(llmPayload));

    const scorecard = await generateScorecard(
      { complete },
      {
        problem,
        code: "def twoSum(nums, target):\n    pass",
        transcript: [],
        history: history({ solved: true, submitAttempts: 1, bestPassed: 5, bestTotal: 5 }),
        durationMs: 600_000,
      },
    );

    expect(scorecard.correctness.score).toBe(4);
    expect(scorecard.correctness.passed).toBe(5);
    expect(scorecard.complexity.score).toBe(3);
    expect(scorecard.problemTitle).toBe("Two Sum");
    expect(scorecard.durationMs).toBe(600_000);
    expect(complete).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ role: "system" })]),
      expect.objectContaining({ jsonSchema: expect.objectContaining({ name: "scorecard" }) }),
    );
  });

  it("counts distinct problem ids plus the scored problem, excluding legacy messages", async () => {
    const card = await generateScorecard(
      { complete: async () => JSON.stringify(llmPayload) },
      {
        problem,
        transcript: [message(1), message(2), { ...message(3), problemId: "legacy" }],
        history: history({}),
        durationMs: 90_000,
        code: "",
      },
    );
    expect(scorecardSchema.parse(card)).toMatchObject({ problemCount: 2 });
    expect(scorecardSchema.safeParse({ ...card, problemCount: undefined }).success).toBe(true);
    for (const invalid of [0, -1, 1.5, "2"]) {
      expect(scorecardSchema.safeParse({ ...card, problemCount: invalid }).success).toBe(false);
    }
  });

  it("rejects malformed LLM output", async () => {
    const complete = vi
      .fn()
      .mockResolvedValue(JSON.stringify({ ...llmPayload, complexity: { score: 9, evidence: [] } }));

    await expect(
      generateScorecard(
        { complete },
        {
          problem,
          code: "",
          transcript: [],
          history: history({}),
          durationMs: 0,
        },
      ),
    ).rejects.toThrow();
  });
});

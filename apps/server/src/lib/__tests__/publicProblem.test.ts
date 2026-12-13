import type { ProblemDetail } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { toPublicProblemDetail } from "../publicProblem.js";

// d01-solution-privacy: the one place a problem detail turns public (R-21).

function detail(solution: string | null): ProblemDetail {
  return {
    id: "p1",
    slug: "two-sum",
    title: "Two Sum",
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: "Given an array...",
    constraints: [],
    solution,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    visibleTestCases: [],
    boilerplate: null,
  };
}

describe("toPublicProblemDetail", () => {
  it.each([
    ["a stored solution", "Use a hash map", true],
    ["no solution", null, false],
    ["an empty solution", "", false],
  ])("drops the solution key and reports hasSolution for %s", (_label, solution, expected) => {
    const result = toPublicProblemDetail(detail(solution));

    expect(result).not.toHaveProperty("solution");
    expect(result.hasSolution).toBe(expected);
  });

  it("keeps every other field and leaves the input untouched", () => {
    const input = detail("Use a hash map");

    const { hasSolution, ...rest } = toPublicProblemDetail(input);

    const { solution: _solution, ...expected } = input;
    expect(rest).toEqual(expected);
    expect(hasSolution).toBe(true);
    expect(input.solution).toBe("Use a hash map");
  });
});

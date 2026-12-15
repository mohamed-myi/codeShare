import { describe, expect, it } from "vitest";
import { fixtures } from "../seeds/data/index.js";
import type { ProblemFixture } from "../seeds/data/types.js";

// AC-L46a: subscripts in seed problem text use an underscore (a_i, start_i, x_1).
// A fixed list of bare subscript forms that must not appear as a word in any
// description or constraint. A name in the fixture's boilerplate.parameterNames
// is a name, not a subscript, and is skipped for that problem.
const BARE_SUBSCRIPT_FORMS = [
  "index1",
  "index2",
  "ai",
  "aj",
  "bi",
  "bj",
  "ci",
  "cj",
  "ri",
  "ui",
  "vi",
  "wi",
  "xi",
  "xj",
  "yi",
  "yj",
  "x1",
  "y1",
  "si",
  "sk",
  "sn",
  "s1",
  "s2",
  "s3",
  "t1",
  "t2",
  "t3",
  "tm",
  "starti",
  "endi",
  "fromi",
  "toi",
  "lefti",
  "righti",
  "pricei",
] as const;

function findFixture(slug: string): ProblemFixture {
  const fixture = fixtures.find((item) => item.problem.slug === slug);
  if (!fixture) {
    throw new Error(`missing fixture ${slug}`);
  }
  return fixture;
}

function problemText(fixture: ProblemFixture): string[] {
  return [fixture.problem.description, ...fixture.problem.constraints];
}

describe("seed problem text subscripts (AC-L46a)", () => {
  it("no description or constraint contains a bare subscript form as a word", () => {
    const offenders: string[] = [];

    for (const fixture of fixtures) {
      const parameterNames = new Set(fixture.boilerplate.parameterNames);
      for (const text of problemText(fixture)) {
        for (const form of BARE_SUBSCRIPT_FORMS) {
          if (parameterNames.has(form)) continue;
          // Underscore is a word character, so `a_i` never matches `\bai\b`.
          if (new RegExp(`\\b${form}\\b`).test(text)) {
            offenders.push(`${fixture.problem.slug}: ${form}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("writes Course Schedule pairs as [a_i, b_i] in the description and constraints", () => {
    const fixture = findFixture("course-schedule");

    expect(fixture.problem.description).toContain("`prerequisites[i] = [a_i, b_i]`");
    expect(fixture.problem.constraints).toContain("0 <= a_i, b_i < numCourses");
  });

  it("writes interval endpoints as start_i and end_i", () => {
    const fixture = findFixture("meeting-rooms");

    expect(fixture.problem.description).toContain("[start_i, end_i]");
  });

  it("writes point coordinates with x_1, x_i and x_j subscripts", () => {
    const kClosest = findFixture("k-closest-points-to-origin");
    expect(kClosest.problem.description).toContain("[x_i, y_i]");
    expect(kClosest.problem.description).toContain("x_1");
    expect(kClosest.problem.description).toContain("y_1");
    expect(kClosest.problem.constraints).toContain("-10^4 <= x_i, y_i <= 10^4");

    const minCost = findFixture("min-cost-to-connect-all-points");
    const minCostText = problemText(minCost).join("\n");
    expect(minCostText).toContain("x_j");
    expect(minCostText).toContain("y_j");
  });

  it("rewrites Interleaving String's substring notation but keeps its parameter names", () => {
    const fixture = findFixture("interleaving-string");
    const { description, constraints } = fixture.problem;

    expect(fixture.boilerplate.parameterNames).toEqual(expect.arrayContaining(["s1", "s2", "s3"]));
    expect(description).toContain("s = s_1 + s_2 + ... + s_n");
    expect(description).toContain("t = t_1 + t_2 + ... + t_m");
    expect(description).toContain("s_1 + t_1 + s_2 + t_2 + s_3 + t_3 + ...");
    expect(description).toContain("t_1 + s_1 + t_2 + s_2 + t_3 + s_3 + ...");
    expect(description).toContain("Given strings `s1`, `s2`, and `s3`");
    expect(description).not.toContain("s1 + t1");
    expect(description).not.toContain("t1 + s1");
    expect(constraints).toContain("0 <= s1.length, s2.length <= 100");

    // Permutation in String uses s1 and s2 only as parameter names and doesn't change.
    const permutation = findFixture("permutation-in-string");
    expect(permutation.boilerplate.parameterNames).toEqual(expect.arrayContaining(["s1", "s2"]));
    expect(permutation.problem.description).toMatch(/\bs1\b/);
    expect(permutation.problem.description).toMatch(/\bs2\b/);
    expect(permutation.problem.description).not.toContain("s_1");
  });

  it("rewrites Word Ladder's sequence with s_1, s_2, s_k and s_i", () => {
    const fixture = findFixture("word-ladder");
    const { description } = fixture.problem;

    expect(fixture.boilerplate.parameterNames).not.toContain("s1");
    expect(description).toContain("`beginWord -> s_1 -> s_2 -> ... -> s_k`");
    expect(description).toContain("`s_i`");
    expect(description).toContain("`s_k == endWord`");
    expect(description).not.toMatch(/\bs1\b/);
  });

  it("keeps powers in the 10^5 form next to rewritten subscripts", () => {
    const fixture = findFixture("insert-interval");

    expect(fixture.problem.constraints).toContain("0 <= start_i <= end_i <= 10^5");
    for (const item of fixtures) {
      for (const text of problemText(item)) {
        expect(text, item.problem.slug).not.toMatch(/\b10_\d/);
      }
    }
  });
});

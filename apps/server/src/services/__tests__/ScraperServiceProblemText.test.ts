import type { Problem } from "@codeshare/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createScraperService } from "../ScraperService.js";

// AC-L46c and AC-XE6 at the import boundary: the stored description and
// constraints write subscripts as `a_i` and powers as `10^4`.

const createdProblem: Problem = {
  id: "00000000-0000-4000-8000-000000000002",
  slug: "course-schedule",
  title: "Course Schedule",
  difficulty: "medium",
  category: "Algorithms",
  description: "placeholder",
  constraints: [],
  solution: null,
  timeLimitMs: 5000,
  source: "user_submitted",
  sourceUrl: "https://leetcode.com/problems/course-schedule/",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

function buildQuestionResponse() {
  return {
    data: {
      question: {
        title: "Course Schedule",
        difficulty: "Medium",
        categoryTitle: "Algorithms",
        content: `
          <p>You are given an array <code>prerequisites</code> where <code>prerequisites[i] = [a<sub>i</sub>, b<sub>i</sub>]</code> indicates that you must take course <code>b<sub>i</sub></code> first if you want to take course <code>a<sub>i</sub></code>.</p>
          <p><strong class="example">Example 1:</strong></p>
          <pre>
            <strong>Input:</strong> numCourses = 2, prerequisites = [[1,0]]
            <strong>Output:</strong> true
          </pre>
          <p><strong>Constraints:</strong></p>
          <ul>
            <li><code>1 &lt;= numCourses &lt;= 2 * 10<sup>3</sup></code></li>
            <li><code>0 &lt;= prerequisites.length &lt;= 5 * 10<sup>3</sup></code></li>
            <li><code>0 &lt;= a<sub>i</sub>, b<sub>i</sub> &lt; numCourses</code></li>
          </ul>
        `,
        metaData: JSON.stringify({
          name: "canFinish",
          params: [
            { name: "numCourses", type: "integer" },
            { name: "prerequisites", type: "integer[][]" },
          ],
        }),
        codeSnippets: [
          {
            langSlug: "python3",
            code: "class Solution:\n    def canFinish(self, numCourses: int, prerequisites: List[List[int]]) -> bool:\n        pass\n",
          },
        ],
      },
    },
  };
}

describe("ScraperService problem text notation", () => {
  const fetchImpl = vi.fn();
  const findBySourceUrl = vi.fn();
  const findBySlug = vi.fn();
  const restoreProblem = vi.fn();
  const createProblem = vi.fn();
  const createTestCase = vi.fn();
  const createBoilerplate = vi.fn();
  const deleteProblem = vi.fn();

  function buildService() {
    return createScraperService({
      fetchImpl,
      findBySourceUrl,
      findBySlug,
      restoreProblem,
      createProblem,
      createTestCase,
      createBoilerplate,
      deleteProblem,
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    fetchImpl.mockResolvedValue({ ok: true, json: async () => buildQuestionResponse() });
    findBySourceUrl.mockResolvedValue(null);
    findBySlug.mockResolvedValue(null);
    restoreProblem.mockResolvedValue(undefined);
    createProblem.mockResolvedValue(createdProblem);
    createTestCase.mockResolvedValue(null);
    createBoilerplate.mockResolvedValue(null);
    deleteProblem.mockResolvedValue(undefined);
  });

  it("stores <sub> subscripts as a_i in the description", async () => {
    await buildService().importFromUrl("https://leetcode.com/problems/course-schedule/");

    expect(createProblem).toHaveBeenCalledOnce();
    const stored = createProblem.mock.calls[0][0] as { description: string };
    expect(stored.description).toContain("`prerequisites[i] = [a_i, b_i]`");
    expect(stored.description).toContain("course `b_i` first");
    expect(stored.description).not.toMatch(/\[ai, bi\]/);
  });

  it("stores <sup> powers as ^ and <sub> subscripts as _ in the constraints", async () => {
    await buildService().importFromUrl("https://leetcode.com/problems/course-schedule/");

    expect(createProblem).toHaveBeenCalledWith(
      expect.objectContaining({
        constraints: [
          "1 <= numCourses <= 2 * 10^3",
          "0 <= prerequisites.length <= 5 * 10^3",
          "0 <= a_i, b_i < numCourses",
        ],
      }),
    );
  });
});

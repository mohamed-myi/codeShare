import type { Problem } from "@codeshare/shared";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { problemRoutes } from "../../routes/problems.js";

// d01-solution-privacy: AC-XD1a and AC-XD1b for GET /api/problems/:id, with R-21. The
// repository is mocked below the problem service, so the route and the service run as shipped.

const SECRET = 'Use a hash map: SECRET-CHARLIE-55e1 "store complements" as you go.';
const PROBLEM_ID = "00000000-0000-4000-8000-000000000001";

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  findVisible: vi.fn(),
  findBoilerplate: vi.fn(),
}));

vi.mock("@codeshare/db", () => ({
  problemRepository: {
    findAll: vi.fn().mockResolvedValue([]),
    findById: mocks.findById,
  },
  testCaseRepository: {
    findVisible: mocks.findVisible,
  },
  boilerplateRepository: {
    findByProblemAndLanguage: mocks.findBoilerplate,
  },
}));

function row(solution: string | null): Problem {
  return {
    id: PROBLEM_ID,
    slug: "two-sum",
    title: "Two Sum",
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: "Given an array...",
    constraints: ["2 <= nums.length <= 10^4"],
    solution,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

function buildApp() {
  const app = Fastify();
  app.register(problemRoutes, { prefix: "/api" });
  return app;
}

async function getDetail() {
  return buildApp().inject({ method: "GET", url: `/api/problems/${PROBLEM_ID}` });
}

beforeEach(() => {
  mocks.findById.mockReset();
  mocks.findVisible.mockReset().mockResolvedValue([]);
  mocks.findBoilerplate.mockReset().mockResolvedValue({
    id: "bp-1",
    problemId: PROBLEM_ID,
    language: "python",
    template: "def twoSum(nums, target):\n    pass",
    methodName: "twoSum",
    parameterNames: ["nums", "target"],
  });
});

describe("GET /api/problems/:id keeps the solution private (AC-XD1a, AC-XD1b)", () => {
  it("answers hasSolution true and no solution key when a solution is stored", async () => {
    mocks.findById.mockResolvedValue(row(SECRET));

    const res = await getDetail();

    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body).not.toHaveProperty("solution");
    expect(body.hasSolution).toBe(true);
    expect(res.body).not.toContain(JSON.stringify(SECRET).slice(1, -1));
    expect(res.body).not.toContain("SECRET-CHARLIE-55e1");
  });

  it("keeps the rest of the detail the client reads", async () => {
    mocks.findById.mockResolvedValue(row(SECRET));

    const body = (await getDetail()).json() as Record<string, unknown>;

    expect(body).toMatchObject({
      id: PROBLEM_ID,
      title: "Two Sum",
      description: "Given an array...",
      constraints: ["2 <= nums.length <= 10^4"],
      visibleTestCases: [],
      boilerplate: { methodName: "twoSum", parameterNames: ["nums", "target"] },
      hasSolution: true,
    });
  });

  it("answers hasSolution false when no solution is stored", async () => {
    mocks.findById.mockResolvedValue(row(null));

    const body = (await getDetail()).json() as Record<string, unknown>;

    expect(body).not.toHaveProperty("solution");
    expect(body.hasSolution).toBe(false);
  });

  it("answers hasSolution false when the stored solution is empty", async () => {
    mocks.findById.mockResolvedValue(row(""));

    const body = (await getDetail()).json() as Record<string, unknown>;

    expect(body).not.toHaveProperty("solution");
    expect(body.hasSolution).toBe(false);
  });
});

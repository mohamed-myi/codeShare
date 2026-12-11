import { describe, expect, it } from "vitest";
import {
  editorResetSchema,
  executionRenewedPayloadSchema,
  executionResultSchema,
  executionStartedPayloadSchema,
  harnessResultSchema,
  hintResponseSchema,
  problemImportSchema,
  roomClosedPayloadSchema,
  roomCodeSchema,
  roomCreateSchema,
  solutionRevealedPayloadSchema,
  userJoinSchema,
} from "../validation.js";

describe("userJoinSchema", () => {
  it("rejects display names that are only whitespace", () => {
    const result = userJoinSchema.safeParse({
      displayName: "   ",
    });

    expect(result.success).toBe(false);
  });
});

describe("editorResetSchema", () => {
  it("accepts no payload or an empty object", () => {
    expect(editorResetSchema.safeParse(undefined).success).toBe(true);
    expect(editorResetSchema.safeParse({}).success).toBe(true);
  });

  it("rejects any field, so a client can't pick the problem", () => {
    expect(editorResetSchema.safeParse({ problemId: "p1" }).success).toBe(false);
    expect(editorResetSchema.safeParse("reset").success).toBe(false);
  });
});

describe("hintResponseSchema", () => {
  it("accepts the id of the request being answered", () => {
    const requestId = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";
    expect(hintResponseSchema.safeParse({ requestId }).data).toEqual({ requestId });
  });

  it.each([
    undefined,
    {},
    { requestId: "" },
    { requestId: "not-a-uuid" },
    { requestId: 1 },
  ])("rejects %j", (payload) => {
    expect(hintResponseSchema.safeParse(payload).success).toBe(false);
  });
});

describe("roomCreateSchema", () => {
  it("requires a display name alongside the room mode", () => {
    const result = roomCreateSchema.safeParse({
      mode: "collaboration",
      displayName: "Alice",
    });

    expect(result.success).toBe(true);
    expect(result.success && result.data.displayName).toBe("Alice");
  });

  it("rejects a missing display name", () => {
    const result = roomCreateSchema.safeParse({
      mode: "collaboration",
    });

    expect(result.success).toBe(false);
  });

  it("trims surrounding whitespace from display names", () => {
    const result = roomCreateSchema.safeParse({
      mode: "interview",
      displayName: "  Alice  ",
    });

    expect(result.success).toBe(true);
    expect(result.success && result.data.displayName).toBe("Alice");
  });

  it("rejects display names that are only whitespace", () => {
    const result = roomCreateSchema.safeParse({
      mode: "collaboration",
      displayName: "   ",
    });

    expect(result.success).toBe(false);
  });
});

describe("roomCodeSchema", () => {
  it("accepts 3+3 base32 room codes", () => {
    expect(roomCodeSchema.safeParse("ab2-ef7").success).toBe(true);
  });

  it("normalizes uppercase room codes with surrounding whitespace", () => {
    const result = roomCodeSchema.safeParse("  AB2-EF7  ");

    expect(result.success).toBe(true);
    expect(result.success && result.data).toBe("ab2-ef7");
  });

  it("rejects longer room codes", () => {
    expect(roomCodeSchema.safeParse("abcd-efgh").success).toBe(false);
  });

  it("rejects characters outside the room alphabet", () => {
    expect(roomCodeSchema.safeParse("ab1-ef0").success).toBe(false);
  });
});

describe("problemImportSchema", () => {
  it("canonicalizes valid LeetCode URLs", () => {
    const result = problemImportSchema.safeParse({
      leetcodeUrl: "http://www.leetcode.com/problems/two-sum/description/",
    });

    expect(result.success).toBe(true);
    expect(result.success && result.data.leetcodeUrl).toBe(
      "https://leetcode.com/problems/two-sum/",
    );
  });

  it("rejects non-LeetCode URLs", () => {
    const result = problemImportSchema.safeParse({
      leetcodeUrl: "https://example.com/problems/two-sum/",
    });

    expect(result.success).toBe(false);
  });
});

describe("harnessResultSchema", () => {
  it("accepts actual-only case results from the Judge0 harness", () => {
    const result = harnessResultSchema.safeParse({
      results: [
        { index: 0, status: "ok", elapsed_ms: 12, got_json: [0, 1], got_repr: "[0, 1]" },
        {
          index: 1,
          status: "error",
          elapsed_ms: 3,
          error: "ValueError: bad input",
          error_truncated: true,
        },
        { index: 2, status: "unserializable", elapsed_ms: 4, got_repr: "<object object>" },
      ],
      userStdout: "debug output",
      metadata: { userStdoutTruncated: true },
    });

    expect(result.success).toBe(true);
  });

  it("rejects invalid truncation metadata", () => {
    const result = harnessResultSchema.safeParse({
      results: [{ index: 0, status: "error", elapsed_ms: 3, error: "ValueError" }],
      userStdout: "debug output",
      metadata: { userStdoutTruncated: "yes" },
    });

    expect(result.success).toBe(false);
  });

  it("rejects legacy harness payloads that grade inside Python", () => {
    const result = harnessResultSchema.safeParse({
      results: [{ index: 0, passed: true, elapsed_ms: 12, got: null, expected: null }],
      userStdout: "",
    });

    expect(result.success).toBe(false);
  });

  it("rejects ok cases without a JSON actual output", () => {
    const result = harnessResultSchema.safeParse({
      results: [{ index: 0, status: "ok", elapsed_ms: 12, got_repr: "[0, 1]" }],
      userStdout: "",
    });

    expect(result.success).toBe(false);
  });
});

describe("executionResultSchema", () => {
  it("accepts run and submit results", () => {
    const run = {
      type: "run",
      passed: 1,
      total: 2,
      cases: [
        { index: 0, passed: true, elapsedMs: 3 },
        { index: 1, passed: false, elapsedMs: 4, got: "1", expected: "2", slow: false },
      ],
      userStdout: "debug\n",
      output: { hasTruncatedUserStdout: false },
    };
    const submit = {
      type: "submit",
      passed: 3,
      total: 4,
      firstFailure: { index: 2, input: "[1]", got: "1", expected: "2" },
    };

    expect(executionResultSchema.parse(run)).toEqual(run);
    expect(executionResultSchema.parse(submit)).toEqual(submit);
    expect(executionResultSchema.parse({ ...submit, firstFailure: null }).type).toBe("submit");
  });

  it("rejects an unknown result type or a malformed case", () => {
    expect(executionResultSchema.safeParse({ type: "debug", passed: 0, total: 0 }).success).toBe(
      false,
    );
    expect(
      executionResultSchema.safeParse({
        type: "run",
        passed: 0,
        total: 1,
        cases: [{ index: "0", passed: true, elapsedMs: 1 }],
        userStdout: "",
      }).success,
    ).toBe(false);
  });
});

describe("solutionRevealedPayloadSchema", () => {
  it.each([
    { solution: "def solve(): pass", problemId: "p1" },
    // Older servers send no problemId.
    { solution: "def solve(): pass" },
  ])("accepts %j", (payload) => {
    expect(solutionRevealedPayloadSchema.safeParse(payload).data).toEqual(payload);
  });

  it.each([
    { problemId: "p1" },
    { solution: 42, problemId: "p1" },
    { solution: "def solve(): pass", problemId: "" },
    null,
  ])("rejects %j", (payload) => {
    expect(solutionRevealedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("executionStartedPayloadSchema", () => {
  it.each([
    { executionType: "run" },
    { executionType: "submit", executionStaleInMs: 0 },
    { executionType: "run", executionStaleInMs: 45_000 },
  ])("accepts %j", (payload) => {
    expect(executionStartedPayloadSchema.safeParse(payload).data).toEqual(payload);
  });

  it.each([
    {},
    { executionType: "debug" },
    { executionType: "run", executionStaleInMs: -1 },
    { executionType: "run", executionStaleInMs: "45000" },
    { executionType: "run", executionStaleInMs: Number.POSITIVE_INFINITY },
  ])("rejects %j", (payload) => {
    expect(executionStartedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("executionRenewedPayloadSchema", () => {
  it("accepts the time left on the renewed claim", () => {
    const payload = { executionStaleInMs: 45_000 };
    expect(executionRenewedPayloadSchema.safeParse(payload).data).toEqual(payload);
  });

  it.each([
    {},
    { executionStaleInMs: -1 },
    { executionStaleInMs: null },
    null,
  ])("rejects %j", (payload) => {
    expect(executionRenewedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("roomClosedPayloadSchema", () => {
  it("accepts the reason the room closed", () => {
    const payload = { reason: "This room has closed." };
    expect(roomClosedPayloadSchema.safeParse(payload).data).toEqual(payload);
  });

  it.each([{}, { reason: "" }, { reason: 5 }, null])("rejects %j", (payload) => {
    expect(roomClosedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

import type { BoilerplateTemplate, ExecutionError, Problem, TestCase } from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createJudge0Client } from "../../clients/Judge0Client.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { createTestConfig } from "../helpers/configHelper.js";
import { type CapturedLogs, createCapturingLogger } from "../helpers/logCaptureHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-H1a through the run path: the real Judge0 client answers 401, 403, 429 or 500, the server's
// execution_failed log names the error with status_code and provider_message, and the client gets
// only the runner error (R-6).

const RUNNER_UNAVAILABLE =
  "The code runner isn't available right now. Your code is safe. Try again in a minute.";
const JUDGE0_URL = "http://judge0.test.invalid";
const API_KEY = "test-judge0-key";
const VALID_UUID = "00000000-0000-4000-8000-000000000001";

const mockProblem: Problem = {
  id: VALID_UUID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Given an array of integers...",
  constraints: [],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const mockBoilerplate: BoilerplateTemplate = {
  id: "bp-1",
  problemId: VALID_UUID,
  language: "python",
  template: "class Solution:\n    def twoSum(self, nums, target):\n        pass",
  methodName: "twoSum",
  parameterNames: ["nums", "target"],
};

const visibleTestCases: TestCase[] = [
  {
    id: "tc-1",
    problemId: VALID_UUID,
    input: { nums: [2, 7, 11, 15], target: 9 },
    expectedOutput: [0, 1],
    isVisible: true,
    orderIndex: 0,
  },
];

const mockFindVisible = vi.hoisted(() => vi.fn());
const mockFindByProblemId = vi.hoisted(() => vi.fn());
const mockFindByProblemAndLanguage = vi.hoisted(() => vi.fn());
const mockFindProblemById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: mockFindVisible,
    findByProblemId: mockFindByProblemId,
  },
  boilerplateRepository: {
    findByProblemAndLanguage: mockFindByProblemAndLanguage,
  },
  problemRepository: {
    findById: mockFindProblemById,
    findAll: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: vi.fn(),
  },
}));

const realFetch = globalThis.fetch;

/** Answers every Judge0 request with the given status and body; other requests pass through. */
function stubJudge0(status: number, body: string): ReturnType<typeof vi.fn> {
  const judge0Calls = vi.fn();
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(JUDGE0_URL)) {
      judge0Calls(url);
      return Promise.resolve(new Response(body, { status }));
    }
    return realFetch(input, init);
  });
  return judge0Calls;
}

describe("Judge0 provider errors in the run path (AC-H1a)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockFindVisible.mockReset().mockResolvedValue(visibleTestCases);
    mockFindByProblemId.mockReset().mockResolvedValue(visibleTestCases);
    mockFindByProblemAndLanguage.mockReset().mockResolvedValue(mockBoilerplate);
    mockFindProblemById.mockReset().mockResolvedValue(mockProblem);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(logs: CapturedLogs) {
    const store = new MemoryRoomStore();
    const room = await createRoomHandle(store, "collaboration");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
    });
    const doc = new Y.Doc();
    yjsDocs.set(room.roomCode, doc);
    doc
      .getText("monaco")
      .insert(0, "class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]");
    const server = await createTestServer();
    cleanup = server.cleanup;
    const judge0Client = createJudge0Client(
      createTestConfig({
        JUDGE0_API_URL: JUDGE0_URL,
        JUDGE0_API_KEY: API_KEY,
        JUDGE0_CB_FAILURE_THRESHOLD: 100,
      }),
    );
    setupSocketIO(server.io, logs.logger, {
      roomDocs: roomDocsFrom((code) => yjsDocs.get(code)),
      roomStore: store,
      judge0Client,
      dailyLimit: 100,
    });

    const alice = createTestClient(server.port, room.roomCode);
    clients.push(alice);
    await waitForEvent(alice, "connect");
    const joined = waitForEvent(alice, SocketEvents.USER_JOINED);
    alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joined;
    return { alice };
  }

  /** Runs once, records every event the client got, and returns the run's error. */
  async function runForError(
    alice: ClientSocket,
  ): Promise<{ error: ExecutionError; seen: string }> {
    const seen: unknown[] = [];
    alice.onAny((event: string, ...args: unknown[]) => seen.push([event, args]));
    const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
    alice.emit(SocketEvents.CODE_RUN);
    const payload = await error;
    await new Promise((resolve) => setTimeout(resolve, 100));
    alice.offAny();
    return { error: payload, seen: JSON.stringify(seen) };
  }

  async function failureLog(logs: CapturedLogs): Promise<Record<string, unknown>> {
    await new Promise((resolve) => logs.logger.flush(() => resolve(undefined)));
    const entries = logs.byEvent("execution_failed");
    expect(entries).toHaveLength(1);
    return entries[0] as Record<string, unknown>;
  }

  it.each([
    [401, "auth_rejected"],
    [403, "auth_rejected"],
    [429, "rate_limited"],
    [500, "http_error"],
  ])("a %i answer logs error_type %s with status_code and provider_message", async (status, errorType) => {
    const logs = createCapturingLogger();
    const providerText = `{"message":"Provider refused the request (${status})"}`;
    const judge0Calls = stubJudge0(status, providerText);
    const { alice } = await setup(logs);

    const { error, seen } = await runForError(alice);

    expect(judge0Calls).toHaveBeenCalled();
    expect(await failureLog(logs)).toMatchObject({
      dependency: "judge0",
      error_type: errorType,
      status_code: status,
      provider_message: providerText,
    });
    expect(error.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    expect(error.message).toBe(RUNNER_UNAVAILABLE);
    expect(seen).not.toContain("Provider refused the request");
    expect(seen).not.toMatch(/judge0|rapidapi/i);
  });

  it("logs a cut, single-line, redacted provider message and sends none of it to the client", async () => {
    const logs = createCapturingLogger();
    const body = `Forbidden:\nkey ${API_KEY} is not subscribed\r\n${"z".repeat(400)}`;
    stubJudge0(403, body);
    const { alice } = await setup(logs);

    const { error, seen } = await runForError(alice);

    const entry = await failureLog(logs);
    const message = String(entry.provider_message);
    expect(entry.error_type).toBe("auth_rejected");
    expect(message.length).toBeLessThanOrEqual(200);
    expect(message).not.toMatch(/[\r\n]/);
    expect(message).toContain("[redacted]");
    expect(message).toContain("Forbidden:");
    expect(logs.text()).not.toContain(API_KEY);
    expect(error.message).toBe(RUNNER_UNAVAILABLE);
    expect(seen).not.toContain("Forbidden");
    expect(seen).not.toContain("redacted");
    expect(seen).not.toContain(API_KEY);
  });
});

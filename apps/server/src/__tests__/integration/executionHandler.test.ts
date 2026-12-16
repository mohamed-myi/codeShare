import { Writable } from "node:stream";
import type {
  BoilerplateTemplate,
  ExecutionError,
  ExecutionResultPayload,
  ExecutionStartedPayload,
  Problem,
  RunResult,
  SubmitResult,
  TestCase,
} from "@codeshare/shared";
import {
  EXECUTION_OUTPUT_LIMITS,
  ExecutionErrorType,
  RUNNER_UNAVAILABLE_MESSAGE,
  SocketEvents,
} from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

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

const allTestCases: TestCase[] = [
  ...visibleTestCases,
  {
    id: "tc-2",
    problemId: VALID_UUID,
    input: { nums: [3, 2, 4], target: 6 },
    expectedOutput: [1, 2],
    isVisible: false,
    orderIndex: 1,
  },
];

// Mocks
const mockSubmit = vi.hoisted(() => vi.fn());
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

function createMemoryStream(chunks: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
}

function parseLogEntries(chunks: string[]): Array<Record<string, unknown>> {
  return chunks
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((entry) => JSON.parse(entry) as Record<string, unknown>);
}

let logger = createLogger("silent");
let logChunks: string[] = [];

function extractNonceFromHarness(harnessSource: string): string {
  const match =
    harnessSource.match(/===HARNESS_RESULT_([a-f0-9]+)===/) ??
    harnessSource.match(/_NONCE = "([a-f0-9]+)"/);
  return match?.[1] ?? "unknown";
}

function makeSuccessStdout(results: unknown[], nonce: string): string {
  const payload = JSON.stringify({ results, userStdout: "" });
  return `===HARNESS_RESULT_${nonce}===\n${payload}\n===END_HARNESS_RESULT_${nonce}===\n`;
}

function makeOkHarnessResult(index: number, gotJson: unknown, elapsedMs = 10) {
  return {
    index,
    status: "ok",
    elapsed_ms: elapsedMs,
    got_json: gotJson,
    got_repr: JSON.stringify(gotJson),
  };
}

function mockJudge0Success(
  results: unknown[],
  overrides?: Partial<{ stderr: string | null; time: string | null; memory: number | null }>,
) {
  return (harnessSource: string) => {
    const nonce = extractNonceFromHarness(harnessSource);
    return Promise.resolve({
      stdout: makeSuccessStdout(results, nonce),
      stderr: overrides?.stderr ?? null,
      status: { id: 3, description: "Accepted" },
      time: overrides?.time ?? "0.01",
      memory: overrides?.memory ?? 9000,
    });
  };
}

describe("Execution handler", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  function getDoc(roomCode: string): Y.Doc | undefined {
    return yjsDocs.get(roomCode);
  }

  beforeEach(async () => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
    await globalCounters.reset();
    mockSubmit.mockReset();
    mockFindVisible.mockReset();
    mockFindByProblemId.mockReset();
    mockFindByProblemAndLanguage.mockReset();
    mockFindProblemById.mockReset();

    mockFindVisible.mockResolvedValue(visibleTestCases);
    mockFindByProblemId.mockResolvedValue(allTestCases);
    mockFindByProblemAndLanguage.mockResolvedValue(mockBoilerplate);
    mockFindProblemById.mockResolvedValue(mockProblem);
  });

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  async function setup(opts?: {
    dailyLimit?: number;
    ipRateLimiter?: RateLimitConsumer;
    judge0ExecPerHour?: number;
    maxCodeBytes?: number;
    roomStore?: RoomStore;
  }) {
    const store = opts?.roomStore ?? wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");

    const doc = new Y.Doc();
    yjsDocs.set(room.roomCode, doc);
    doc
      .getText("monaco")
      .insert(0, "class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]");

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom(getDoc),
      roomStore: store,
      judge0Client: { submit: mockSubmit },
      dailyLimit: opts?.dailyLimit ?? 100,
      ipRateLimiter: opts?.ipRateLimiter,
      judge0ExecPerHour: opts?.judge0ExecPerHour,
      maxCodeBytes: opts?.maxCodeBytes,
    });

    return { server, room, doc, store };
  }

  function connectClient(port: number, roomCode: string): ClientSocket {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    return client;
  }

  async function joinUser(client: ClientSocket, displayName: string) {
    const userJoinedPromise = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await userJoinedPromise;
  }

  // --- CODE_RUN tests ---

  describe("CODE_RUN", () => {
    it("happy path: both clients receive EXECUTION_STARTED then EXECUTION_RESULT (RunResult)", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation(mockJudge0Success([makeOkHarnessResult(0, [0, 1])]));

      const alice = connectClient(server.port, room.roomCode);
      const bob = connectClient(server.port, room.roomCode);
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);
      await joinUser(alice, "Alice");
      const userJoinedPromise2 = waitForEvent(alice, SocketEvents.USER_JOINED);
      await joinUser(bob, "Bob");
      await userJoinedPromise2;

      const aliceStarted = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      const bobStarted = waitForEvent(bob, SocketEvents.EXECUTION_STARTED);
      const aliceResult = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
      const bobResult = waitForEvent<RunResult>(bob, SocketEvents.EXECUTION_RESULT);

      alice.emit(SocketEvents.CODE_RUN);

      await Promise.all([aliceStarted, bobStarted]);
      const [result] = await Promise.all([aliceResult, bobResult]);

      expect(result.type).toBe("run");
      expect(result.passed).toBe(1);
      expect(result.total).toBe(1);
      expect(result.cases[0].passed).toBe(true);
    });

    it("sends the start and the result with the store versions of the claim and its release", async () => {
      const { server, room, store } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });
      mockSubmit.mockImplementation(mockJudge0Success([makeOkHarnessResult(0, [0, 1])]));
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");
      const started = waitForEvent<ExecutionStartedPayload>(alice, SocketEvents.EXECUTION_STARTED);
      const result = waitForEvent<ExecutionResultPayload>(alice, SocketEvents.EXECUTION_RESULT);

      alice.emit(SocketEvents.CODE_RUN);

      // The claim is the 3rd commit; renewals may land before the release.
      expect((await started).stateVersion).toBe(3);
      expect((await result).stateVersion).toBe((await store.get(room.roomCode))?.version);
      expect((await result).stateVersion).toBeGreaterThan(3);
    });

    it("run includes visible + custom test cases", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.customTestCases = [{ input: { nums: [1, 3], target: 4 }, expectedOutput: [0, 1] }];
      });

      mockSubmit.mockImplementation(
        mockJudge0Success([makeOkHarnessResult(0, [0, 1]), makeOkHarnessResult(1, [0, 1], 5)]),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_RUN);
      const runResult = await result;

      expect(runResult.total).toBe(2);
    });

    it("execution locking: executionInProgress true during, false after", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      let resolveSubmit!: (value: unknown) => void;
      let capturedNonce = "unknown";
      mockSubmit.mockImplementation((harnessSource: string) => {
        capturedNonce = extractNonceFromHarness(harnessSource);
        return new Promise((resolve) => {
          resolveSubmit = resolve;
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const executionResultPromise = waitForEvent(alice, SocketEvents.EXECUTION_RESULT);
      const executionStartedPromise = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      alice.emit(SocketEvents.CODE_RUN);
      await executionStartedPromise;
      expect((await room.read()).executionInProgress).toBe(true);

      resolveSubmit({
        stdout: makeSuccessStdout([makeOkHarnessResult(0, [0, 1])], capturedNonce),
        stderr: null,
        status: { id: 3, description: "Accepted" },
        time: "0.01",
        memory: 9000,
      });

      await executionResultPromise;
      expect((await room.read()).executionInProgress).toBe(false);
    });
  });

  describe("CODE_SUBMIT", () => {
    it("does not leak hidden testcase input in the first failure payload", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation(
        mockJudge0Success([makeOkHarnessResult(0, [0, 1]), makeOkHarnessResult(1, [0, 2], 9)]),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const resultPromise = waitForEvent<SubmitResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_SUBMIT);
      const result = await resultPromise;

      expect(result.type).toBe("submit");
      expect(result.firstFailure).not.toBeNull();
      expect(result.firstFailure?.input).toBe("");
      expect(result.firstFailure?.expected).toMatch(/hidden/i);
      expect(result.firstFailure?.got).toMatch(/hidden/i);
    });
  });

  // --- CODE_SUBMIT tests ---

  describe("CODE_SUBMIT", () => {
    it("happy path: all DB test cases used, SubmitResult returned", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation(
        mockJudge0Success([makeOkHarnessResult(0, [0, 1]), makeOkHarnessResult(1, [1, 2], 8)]),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const result = waitForEvent<SubmitResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_SUBMIT);
      const submitResult = await result;

      expect(submitResult.type).toBe("submit");
      expect(submitResult.passed).toBe(2);
      expect(submitResult.total).toBe(2);
      expect(submitResult.firstFailure).toBeNull();
    });

    it("custom test cases NOT included in submit", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.customTestCases = [{ input: { nums: [99], target: 99 }, expectedOutput: 99 }];
      });

      mockSubmit.mockImplementation(
        mockJudge0Success([makeOkHarnessResult(0, [0, 1]), makeOkHarnessResult(1, [1, 2], 8)]),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const result = waitForEvent<SubmitResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_SUBMIT);
      const submitResult = await result;

      // Should only have 2 (all DB test cases), not 3 (with custom)
      expect(submitResult.total).toBe(2);
    });

    it("sends only test case inputs to Judge0 when submitting hidden cases", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockFindByProblemId.mockResolvedValueOnce([
        { ...allTestCases[0], expectedOutput: "visible-secret-expected" },
        { ...allTestCases[1], expectedOutput: "hidden-secret-expected" },
      ]);
      mockSubmit.mockImplementation(
        mockJudge0Success([
          makeOkHarnessResult(0, "visible-secret-expected"),
          makeOkHarnessResult(1, "hidden-secret-expected", 8),
        ]),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const result = waitForEvent<SubmitResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_SUBMIT);
      await result;

      const harnessSource = mockSubmit.mock.calls[0][0] as string;
      expect(harnessSource).toContain('"input":{"nums":[2,7,11,15],"target":9}');
      expect(harnessSource).toContain('"input":{"nums":[3,2,4],"target":6}');
      expect(harnessSource).not.toContain("expectedOutput");
      expect(harnessSource).not.toContain("visible-secret-expected");
      expect(harnessSource).not.toContain("hidden-secret-expected");
    });
  });

  // --- Error handling tests ---

  describe("error handling", () => {
    it("rejects execution when the code exceeds the configured size limit", async () => {
      const store = wrapStoreForPurity(new MemoryRoomStore());
      const room = await createRoomHandle(store, "collaboration");
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      const doc = new Y.Doc();
      yjsDocs.set(room.roomCode, doc);
      doc.getText("monaco").insert(0, "x".repeat(64));

      const server = await createTestServer();
      cleanup = server.cleanup;

      setupSocketIO(server.io, logger, {
        roomDocs: roomDocsFrom(getDoc),
        roomStore: store,
        judge0Client: { submit: mockSubmit },
        dailyLimit: 100,
        maxCodeBytes: 32,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.CODE_SIZE_LIMIT);
      expect(errPayload.message).toContain("Code size limit exceeded");
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("Judge0 API error (non-200 throw) -> EXECUTION_ERROR runner_unavailable", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockRejectedValue(new Error("Judge0 API error: 429"));

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);

      await started;
      const errPayload = await error;
      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    });

    it("logs Judge0 dependency metadata once at the execution ownership layer", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      const dependencyError = Object.assign(new Error("Judge0 API error: 429"), {
        dependency: "judge0",
        operation: "submit",
        errorType: "http_error",
        statusCode: 429,
        isTimeout: false,
      });
      mockSubmit.mockRejectedValue(dependencyError);

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      await error;

      await new Promise((resolve) => logger.flush(resolve));
      const executionFailure = parseLogEntries(logChunks).find(
        (entry) => entry.event === "execution_failed",
      );

      expect(executionFailure).toBeDefined();
      expect(executionFailure).toMatchObject({
        dependency: "judge0",
        operation: "submit",
        error_type: "http_error",
        status_code: 429,
        is_timeout: false,
      });
    });

    it("Judge0 timeout (AbortError) -> runner_unavailable", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      const abortError = new DOMException("The operation was aborted", "AbortError");
      mockSubmit.mockRejectedValue(abortError);

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    });

    it("Judge0 compilation error (status.id === 6) -> compilation_error with stderr", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockResolvedValue({
        stdout: null,
        stderr: "SyntaxError: invalid syntax",
        status: { id: 6, description: "Compilation Error" },
        time: null,
        memory: null,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe("compilation_error");
      expect(errPayload.message).toContain("SyntaxError");
    });

    it("accepted response with a harness compilation marker -> compilation_error", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        return Promise.resolve({
          stdout: `===HARNESS_COMPILATION_ERROR_${nonce}===\n{"error":"SyntaxError: future feature annotations is not defined"}\n===END_HARNESS_COMPILATION_ERROR_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.COMPILATION_ERROR);
      expect(errPayload.message).toContain("SyntaxError");
    });

    it("Judge0 TLE (status.id === 5) -> timeout", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockResolvedValue({
        stdout: null,
        stderr: null,
        status: { id: 5, description: "Time Limit Exceeded" },
        time: "5.0",
        memory: 256000,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe("timeout");
    });

    it("Judge0 runtime error (status.id === 11) -> runtime_error with stderr", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockResolvedValue({
        stdout: null,
        stderr: "ZeroDivisionError: division by zero",
        status: { id: 11, description: "Runtime Error (NZEC)" },
        time: "0.01",
        memory: 9000,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe("runtime_error");
      expect(errPayload.message).toContain("ZeroDivisionError");
    });

    it("accepted response with a harness runtime marker -> runtime_error", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        return Promise.resolve({
          stdout: `===HARNESS_RUNTIME_ERROR_${nonce}===\n{"error":"ModuleNotFoundError: No module named 'sortedcontainers'"}\n===END_HARNESS_RUNTIME_ERROR_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNTIME_ERROR);
      expect(errPayload.message).toContain("ModuleNotFoundError");
    });

    it("harness parse failure (no markers) -> runner_unavailable", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockResolvedValue({
        stdout: "some unexpected output without markers",
        stderr: null,
        status: { id: 3, description: "Accepted" },
        time: "0.01",
        memory: 9000,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    });

    it("oversized harness payload -> output_limit before schema validation", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        const oversizedPayload = "x".repeat(EXECUTION_OUTPUT_LIMITS.HARNESS_PAYLOAD_CHARS + 1);
        return Promise.resolve({
          stdout: `===HARNESS_RESULT_${nonce}===\n${oversizedPayload}\n===END_HARNESS_RESULT_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.OUTPUT_LIMIT);
    });

    it("emits run result metadata for capped user stdout", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        return Promise.resolve({
          stdout: `===HARNESS_RESULT_${nonce}===\n${JSON.stringify({
            results: [makeOkHarnessResult(0, [0, 1])],
            userStdout: "debug output",
            metadata: { userStdoutTruncated: true },
          })}\n===END_HARNESS_RESULT_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_RUN);
      const runResult = await result;

      expect(runResult.output?.hasTruncatedUserStdout).toBe(true);
    });

    it("does not count a failed pre-submit configuration check as a submission", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.submissionsUsed = 0;
      });
      mockFindByProblemAndLanguage.mockResolvedValueOnce(null);

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
      expect(mockSubmit).not.toHaveBeenCalled();
      expect((await room.read()).submissionsUsed).toBe(0);
    });

    it("counts a submission after reservation even when Judge0 returns a compilation error", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.submissionsUsed = 0;
      });

      mockSubmit.mockResolvedValue({
        stdout: null,
        stderr: "SyntaxError: invalid syntax",
        status: { id: 6, description: "Compilation Error" },
        time: null,
        memory: null,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.COMPILATION_ERROR);
      expect((await room.read()).submissionsUsed).toBe(1);
    });

    it("returns runner_unavailable when harness output fails schema validation", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        return Promise.resolve({
          stdout: `===HARNESS_RESULT_${nonce}===\n{"results":"bad","userStdout":""}\n===END_HARNESS_RESULT_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
      expect(errPayload.message).toBe(RUNNER_UNAVAILABLE_MESSAGE);
    });

    it("returns runner_unavailable when Judge0 returns the legacy Python-graded harness shape", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      mockSubmit.mockImplementation((harnessSource: string) => {
        const nonce = extractNonceFromHarness(harnessSource);
        return Promise.resolve({
          stdout: `===HARNESS_RESULT_${nonce}===\n{"results":[{"index":0,"passed":true,"elapsed_ms":10,"got":null,"expected":null}],"userStdout":""}\n===END_HARNESS_RESULT_${nonce}===\n`,
          stderr: null,
          status: { id: 3, description: "Accepted" },
          time: "0.01",
          memory: 9000,
        });
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR, 500);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    });

    it("rejects execution when the per-IP Judge0 limit is reached", async () => {
      const ipRateLimiter = {
        clear: vi.fn(),
        consume: vi.fn((bucket: string) => {
          if (bucket === "judge0-exec") {
            return { allowed: false, retryAfterSeconds: 17 };
          }
          return { allowed: true, retryAfterSeconds: 0 };
        }),
      } satisfies RateLimitConsumer;
      const { server, room } = await setup({
        ipRateLimiter,
        judge0ExecPerHour: 1,
      });
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.IP_LIMIT);
      expect(errPayload.message).toBe("Too many executions. Try again in 1 minute.");
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("rejects execution when the per-IP Judge0 limiter fails", async () => {
      const ipRateLimiter: RateLimitConsumer = {
        consume: (bucket: string) =>
          bucket === "judge0-exec"
            ? Promise.reject(new Error("redis unavailable"))
            : Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
      };
      const { server, room } = await setup({ ipRateLimiter });
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;

      expect(errPayload.errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
      expect(errPayload.message).toBe(RUNNER_UNAVAILABLE_MESSAGE);
      expect((await room.read()).executionInProgress).toBe(false);
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it.each([
      ["run", SocketEvents.CODE_RUN],
      ["submit", SocketEvents.CODE_SUBMIT],
    ])("rejects a %s while the editor reset is pending and spends nothing", async (_, event) => {
      const consume = vi.fn(async (_bucket: string) => ({ allowed: true, retryAfterSeconds: 0 }));
      const { server, room } = await setup({ ipRateLimiter: { consume } });
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.isEditorResetPending = true;
      });
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(event);
      const payload = await error;

      expect(payload.errorType).toBe(ExecutionErrorType.EDITOR_RESET_PENDING);
      expect(payload.message).toMatch(/reset the editor/i);
      expect((await room.read()).submissionsUsed).toBe(0);
      expect((await room.read()).executionClaim).toBeNull();
      expect(consume.mock.calls.map(([bucket]) => bucket)).not.toContain("judge0-exec");
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("rejects a run when the reset became pending after the room was read", async () => {
      const memory = new MemoryRoomStore();
      // Every read misses the flag, so only the claim's own check can see it.
      const staleReads: RoomStore = {
        ...memory,
        create: (mode) => memory.create(mode),
        update: (code, mutate) => memory.update(code, mutate),
        destroyIf: (code, check) => memory.destroyIf(code, check),
        destroy: (code) => memory.destroy(code),
        count: () => memory.count(),
        get: async (code) => {
          const room = await memory.get(code);
          return room && Room.fromJSON({ ...room.toJSON(), isEditorResetPending: false });
        },
      };
      const { server, room } = await setup({ roomStore: staleReads });
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.isEditorResetPending = true;
      });
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_SUBMIT);

      expect((await error).errorType).toBe(ExecutionErrorType.EDITOR_RESET_PENDING);
      expect((await room.read()).submissionsUsed).toBe(0);
      expect((await room.read()).executionClaim).toBeNull();
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("global daily limit -> EXECUTION_ERROR global_limit (no STARTED)", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });

      // Exhaust global limit
      vi.spyOn(globalCounters, "reserveSubmission").mockResolvedValue(false);

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      alice.emit(SocketEvents.CODE_RUN);
      const errPayload = await error;
      expect(errPayload.errorType).toBe("global_limit");

      vi.restoreAllMocks();
    });

    it("room limit -> EVENT_REJECTED by auth middleware (no STARTED)", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.submissionsUsed = draft.submissionLimit;
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const rejected = waitForEvent<{ event: string; reason: string }>(
        alice,
        SocketEvents.EVENT_REJECTED,
      );
      alice.emit(SocketEvents.CODE_RUN);
      const payload = await rejected;
      expect(payload.event).toBe(SocketEvents.CODE_RUN);
      expect(payload.reason).toMatch(/limit/i);
    });
  });

  describe("stale execution claims", () => {
    function hasLog(event: string): boolean {
      return parseLogEntries(logChunks).some((entry) => entry.event === event);
    }

    it("a stale run still counts toward the room limit", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
        draft.submissionLimit = 1;
        draft.startExecution();
        draft.executionStartedAt = new Date(Date.now() - draft.executionStaleMs - 1_000);
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const rejected = waitForEvent<{ reason: string }>(alice, SocketEvents.EVENT_REJECTED);
      alice.emit(SocketEvents.CODE_RUN);

      expect((await rejected).reason).toBe("Session execution limit reached (1/1).");
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("drops a run that lost its claim before Judge0 and keeps the newer claim", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });
      let releaseBoilerplate!: () => void;
      mockFindByProblemAndLanguage.mockReturnValueOnce(
        new Promise((resolve) => {
          releaseBoilerplate = () => resolve(mockBoilerplate);
        }),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      alice.emit(SocketEvents.CODE_RUN);
      await started;
      const newer = await room.edit((draft) => draft.startExecution());
      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      releaseBoilerplate();

      expect((await error).errorType).toBe(ExecutionErrorType.API_ERROR);
      await vi.waitFor(() => expect(hasLog("execution_claim_lost")).toBe(true));
      expect(mockSubmit).not.toHaveBeenCalled();
      expect((await room.read()).executionClaim).toBe(newer);
      expect((await room.read()).submissionsUsed).toBe(2);
    });

    it("a late finish sends its requester an error and doesn't clear the newer claim", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.problemId = VALID_UUID;
      });
      let finishSubmit!: () => void;
      mockSubmit.mockImplementation(
        (harnessSource: string) =>
          new Promise((resolve) => {
            finishSubmit = () =>
              resolve(mockJudge0Success([makeOkHarnessResult(0, [0, 1])])(harnessSource));
          }),
      );

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      alice.emit(SocketEvents.CODE_RUN);
      await vi.waitFor(() => expect(mockSubmit).toHaveBeenCalled());
      const newer = await room.edit((draft) => draft.startExecution());
      const onResult = vi.fn();
      alice.on(SocketEvents.EXECUTION_RESULT, onResult);
      const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
      finishSubmit();

      expect(await error).toEqual({
        errorType: ExecutionErrorType.API_ERROR,
        message: "Execution was cancelled because another run started.",
        isRunStillActive: true,
        stateVersion: (await room.read()).version,
      });
      expect(onResult).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(hasLog("execution_claim_lost")).toBe(true));
      expect((await room.read()).executionInProgress).toBe(true);
      expect((await room.read()).executionClaim).toBe(newer);
      expect((await room.read()).submissionsUsed).toBe(2);
    });
  });
});

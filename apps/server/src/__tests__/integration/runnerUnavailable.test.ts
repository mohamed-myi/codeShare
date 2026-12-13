import type {
  BoilerplateTemplate,
  ExecutionError,
  Problem,
  RunResult,
  TestCase,
} from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-F8 and R-6: every execution error that isn't caused by the user's code or by a limit the user
// hit reaches the client as 1 error type with 1 fixed text, and no provider detail.

const RUNNER_UNAVAILABLE =
  "The code runner isn't available right now. Your code is safe. Try again in a minute.";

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

const logger = createLogger("silent");

function extractNonce(harnessSource: string): string {
  const match =
    harnessSource.match(/===HARNESS_RESULT_([a-f0-9]+)===/) ??
    harnessSource.match(/_NONCE = "([a-f0-9]+)"/);
  return match?.[1] ?? "unknown";
}

function harnessStdout(payload: string, nonce: string): string {
  return `===HARNESS_RESULT_${nonce}===\n${payload}\n===END_HARNESS_RESULT_${nonce}===\n`;
}

function judge0Response(overrides: Record<string, unknown>) {
  return { stdout: null, stderr: null, time: "0.01", memory: 9000, ...overrides };
}

function okRun(harnessSource: string) {
  const nonce = extractNonce(harnessSource);
  const results = [
    { index: 0, status: "ok", elapsed_ms: 10, got_json: [0, 1], got_repr: "[0, 1]" },
  ];
  return Promise.resolve(
    judge0Response({
      stdout: harnessStdout(JSON.stringify({ results, userStdout: "" }), nonce),
      status: { id: 3, description: "Accepted" },
    }),
  );
}

const USER_CAUSED_TYPES: string[] = [
  ExecutionErrorType.COMPILATION_ERROR,
  ExecutionErrorType.RUNTIME_ERROR,
  ExecutionErrorType.TIMEOUT,
  ExecutionErrorType.IP_LIMIT,
  ExecutionErrorType.ROOM_LIMIT,
  ExecutionErrorType.OUTPUT_LIMIT,
  ExecutionErrorType.EDITOR_RESET_PENDING,
];

/** No provider name, status code, stack trace or internal error text (R-6). */
function expectNoInternals(payload: ExecutionError): void {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/judge0|rapidapi|redis|openai|groq/i);
  expect(payload.message).not.toMatch(/\b[1-5]\d\d\b/);
  expect(text).not.toMatch(/ECONNREFUSED|ETIMEDOUT|stack|at \w+ \(|Error:/);
  expect(text).not.toMatch(/10\.0\.0\.5|6379/);
  const allowedKeys = ["errorType", "message", "stateVersion", "isRunStillActive"];
  for (const key of Object.keys(payload)) {
    expect(allowedKeys).toContain(key);
  }
}

describe("runner errors (AC-F8)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockSubmit.mockReset();
    mockFindVisible.mockReset().mockResolvedValue(visibleTestCases);
    mockFindByProblemId.mockReset().mockResolvedValue(visibleTestCases);
    mockFindByProblemAndLanguage.mockReset().mockResolvedValue(mockBoilerplate);
    mockFindProblemById.mockReset().mockResolvedValue(mockProblem);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  interface SetupOptions {
    roomStore?: RoomStore;
    ipRateLimiter?: RateLimitConsumer;
    maxCodeBytes?: number;
  }

  async function setup(opts: SetupOptions = {}) {
    const store = opts.roomStore ?? new MemoryRoomStore();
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
    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => yjsDocs.get(code)),
      roomStore: store,
      judge0Client: { submit: mockSubmit },
      dailyLimit: 100,
      ipRateLimiter: opts.ipRateLimiter,
      maxCodeBytes: opts.maxCodeBytes,
    });

    const alice = createTestClient(server.port, room.roomCode);
    const bob = createTestClient(server.port, room.roomCode);
    clients.push(alice, bob);
    await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);
    await joinUser(alice, "Alice");
    await joinUser(bob, "Bob");
    return { room, alice, bob };
  }

  async function joinUser(client: ClientSocket, displayName: string) {
    const joined = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await joined;
  }

  /** Runs once and returns the requester's error, after checking it came exactly once. */
  async function runForError(
    client: ClientSocket,
    event: string = SocketEvents.CODE_RUN,
  ): Promise<ExecutionError> {
    const received: ExecutionError[] = [];
    const onError = (payload: ExecutionError) => received.push(payload);
    client.on(SocketEvents.EXECUTION_ERROR, onError);
    try {
      client.emit(event);
      await vi.waitFor(
        () => {
          if (received.length === 0) throw new Error("no error yet");
        },
        { timeout: 3000, interval: 10 },
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(received).toHaveLength(1);
      return received[0] as ExecutionError;
    } finally {
      client.off(SocketEvents.EXECUTION_ERROR, onError);
    }
  }

  /** The error type a runner failure gets: a rejected provider call. */
  async function runnerErrorType(client: ClientSocket): Promise<string> {
    mockSubmit.mockRejectedValueOnce(new Error("Judge0 API error: 502"));
    const error = await runForError(client);
    expect(error.message).toBe(RUNNER_UNAVAILABLE);
    return error.errorType;
  }

  async function expectUnlocked(room: RoomHandle): Promise<void> {
    await vi.waitFor(async () => {
      expect((await room.read()).executionInProgress).toBe(false);
    });
  }

  describe("errors that aren't the user's become 1 type with the fixed text", () => {
    const providerFailures: Array<[string, () => void]> = [
      [
        "the provider answers with an HTTP error",
        () =>
          mockSubmit.mockRejectedValue(
            Object.assign(new Error("Judge0 API error: 502 Bad Gateway"), {
              dependency: "judge0",
              operation: "submit",
              errorType: "http_error",
              statusCode: 502,
              isTimeout: false,
            }),
          ),
      ],
      [
        "the provider answers 429",
        () => mockSubmit.mockRejectedValue(new Error("Judge0 API error: 429")),
      ],
      [
        "the provider call times out",
        () =>
          mockSubmit.mockRejectedValue(new DOMException("The operation was aborted", "AbortError")),
      ],
      [
        "the provider can't be reached",
        () =>
          mockSubmit.mockRejectedValue(
            Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:443"), { code: "ECONNREFUSED" }),
          ),
      ],
      [
        "the runner reports an internal error",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({
              stderr: "/box/script.py: internal error at /usr/lib/isolate",
              status: { id: 13, description: "Internal Error" },
            }),
          ),
      ],
      [
        "the runner reports an exec format error",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({ status: { id: 14, description: "Exec Format Error" } }),
          ),
      ],
      [
        "the runner output has no result markers",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({
              stdout: "some unexpected output without markers",
              status: { id: 3, description: "Accepted" },
            }),
          ),
      ],
      [
        "the runner output fails validation",
        () =>
          mockSubmit.mockImplementation((source: string) =>
            Promise.resolve(
              judge0Response({
                stdout: harnessStdout('{"results":"bad","userStdout":""}', extractNonce(source)),
                status: { id: 3, description: "Accepted" },
              }),
            ),
          ),
      ],
      [
        "the problem's configuration is missing",
        () => mockFindByProblemAndLanguage.mockResolvedValue(null),
      ],
      [
        "the test case lookup fails",
        () => mockFindVisible.mockRejectedValue(new Error('relation "test_cases" does not exist')),
      ],
    ];

    it.each(providerFailures)("sends the fixed text when %s", async (_label, arrange) => {
      const { room, alice } = await setup();
      arrange();

      const error = await runForError(alice);

      expect(error.message).toBe(RUNNER_UNAVAILABLE);
      expect(USER_CAUSED_TYPES).not.toContain(error.errorType);
      expectNoInternals(error);
      await expectUnlocked(room);
    });

    it("sends the fixed text to everyone in the room when the run had started", async () => {
      const { alice, bob } = await setup();
      mockSubmit.mockRejectedValue(new Error("Judge0 API error: 503"));
      const bobError = waitForEvent<ExecutionError>(bob, SocketEvents.EXECUTION_ERROR);

      const aliceError = await runForError(alice);

      expect(aliceError.message).toBe(RUNNER_UNAVAILABLE);
      expect((await bobError).message).toBe(RUNNER_UNAVAILABLE);
      expect((await bobError).errorType).toBe(aliceError.errorType);
    });

    it("uses the same type for a provider error, a timeout and a parse failure", async () => {
      const { alice } = await setup();

      mockSubmit.mockRejectedValueOnce(new Error("Judge0 API error: 500"));
      const httpError = await runForError(alice);
      mockSubmit.mockRejectedValueOnce(new DOMException("The operation was aborted", "AbortError"));
      const timeout = await runForError(alice);
      mockSubmit.mockResolvedValueOnce(
        judge0Response({ stdout: "garbage", status: { id: 3, description: "Accepted" } }),
      );
      const parse = await runForError(alice);

      expect(timeout.errorType).toBe(httpError.errorType);
      expect(parse.errorType).toBe(httpError.errorType);
    });

    it("sends the fixed text on a submit too", async () => {
      const { alice } = await setup();
      mockSubmit.mockRejectedValue(new Error("Judge0 API error: 502"));

      const error = await runForError(alice, SocketEvents.CODE_SUBMIT);

      expect(error.message).toBe(RUNNER_UNAVAILABLE);
      expectNoInternals(error);
    });

    it("sends the fixed text when the room store fails to take the run", async () => {
      const memory = new MemoryRoomStore();
      let failUpdates = false;
      const failing = new Proxy(memory, {
        get(target, prop) {
          if (prop === "update" && failUpdates) {
            return async () => {
              throw new Error("redis connect ECONNREFUSED 10.0.0.5:6379");
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const { alice } = await setup({ roomStore: failing });
      failUpdates = true;

      const error = await runForError(alice);

      expect(error.message).toBe(RUNNER_UNAVAILABLE);
      expect(USER_CAUSED_TYPES).not.toContain(error.errorType);
      expectNoInternals(error);
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("sends the fixed text when the per-IP limit can't be checked", async () => {
      const ipRateLimiter: RateLimitConsumer = {
        consume: (bucket: string) =>
          bucket === "judge0-exec"
            ? Promise.reject(new Error("redis unavailable"))
            : Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
      };
      const { room, alice } = await setup({ ipRateLimiter });

      const error = await runForError(alice);

      expect(error.message).toBe(RUNNER_UNAVAILABLE);
      expect(USER_CAUSED_TYPES).not.toContain(error.errorType);
      expectNoInternals(error);
      await expectUnlocked(room);
    });

    it("lets the next run succeed after a runner error", async () => {
      const { alice } = await setup();
      mockSubmit.mockRejectedValueOnce(new Error("Judge0 API error: 502"));
      const error = await runForError(alice);
      expect(error.message).toBe(RUNNER_UNAVAILABLE);

      mockSubmit.mockImplementation(okRun);
      const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
      alice.emit(SocketEvents.CODE_RUN);

      expect((await result).passed).toBe(1);
    });
  });

  describe("errors caused by the user's code or a limit they hit keep their own type and text", () => {
    it.each([
      [
        "a compilation error",
        {
          stderr: "SyntaxError: invalid syntax",
          status: { id: 6, description: "Compilation Error" },
        },
        ExecutionErrorType.COMPILATION_ERROR,
      ],
      [
        "a runtime error",
        {
          stderr: "ZeroDivisionError: division by zero",
          status: { id: 11, description: "Runtime Error (NZEC)" },
        },
        ExecutionErrorType.RUNTIME_ERROR,
      ],
      [
        "a time limit",
        { status: { id: 5, description: "Time Limit Exceeded" } },
        ExecutionErrorType.TIMEOUT,
      ],
    ])("keeps %s apart from the runner error", async (_label, response, expectedType) => {
      const { alice } = await setup();
      const runnerType = await runnerErrorType(alice);
      mockSubmit.mockResolvedValueOnce(judge0Response(response));

      const error = await runForError(alice);

      expect(error.errorType).toBe(expectedType);
      expect(error.errorType).not.toBe(runnerType);
      expect(error.message).not.toBe(RUNNER_UNAVAILABLE);
    });

    it("keeps the code size limit apart from the runner error", async () => {
      const { room, alice } = await setup({ maxCodeBytes: 200 });
      const runnerType = await runnerErrorType(alice);
      yjsDocs.get(room.roomCode)?.getText("monaco").insert(0, "x".repeat(300));

      const error = await runForError(alice);

      expect(error.message).toContain("Code size limit exceeded");
      expect(error.message).not.toBe(RUNNER_UNAVAILABLE);
      expect(error.errorType).not.toBe(runnerType);
    });

    it("keeps the per-IP limit apart from the runner error", async () => {
      let isLimited = false;
      const ipRateLimiter: RateLimitConsumer = {
        consume: async (bucket: string) =>
          bucket === "judge0-exec" && isLimited
            ? { allowed: false, retryAfterSeconds: 17 }
            : { allowed: true, retryAfterSeconds: 0 },
      };
      const { alice } = await setup({ ipRateLimiter });
      const runnerType = await runnerErrorType(alice);
      isLimited = true;

      const error = await runForError(alice);

      expect(error.errorType).toBe(ExecutionErrorType.IP_LIMIT);
      expect(error.errorType).not.toBe(runnerType);
      expect(error.message).toBe("Too many executions. Try again in 1 minute.");
    });
  });
});

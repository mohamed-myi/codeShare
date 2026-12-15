import type {
  BoilerplateTemplate,
  ExecutionError,
  Problem,
  RunResult,
  TestCase,
} from "@codeshare/shared";
import { EXECUTION_OUTPUT_LIMITS, ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createJudge0Client } from "../../clients/Judge0Client.js";
import { DependencyError } from "../../lib/dependencyError.js";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { createTestConfig } from "../helpers/configHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-M1a: a Run or Submit that ends with the runner error doesn't count toward the room's run
// limit. The run is given back in the store write that ends it. Results of the user's code still
// count 1. AC-M1b: while the Judge0 breaker would refuse the call, a run ends with the runner
// error at once, Judge0 isn't called and no daily run is used. R-5: every request gets an answer.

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

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn(() => Promise.resolve(visibleTestCases)),
    findByProblemId: vi.fn(() => Promise.resolve(visibleTestCases)),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn(() => Promise.resolve(mockBoilerplate)),
  },
  problemRepository: {
    findById: vi.fn(() => Promise.resolve(mockProblem)),
    findAll: vi.fn().mockResolvedValue([]),
  },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

vi.mock("../../services/ProblemService.js", () => ({
  problemService: { getById: vi.fn(() => Promise.resolve(null)) },
}));

const logger = createLogger("silent");

type FetchStub = (url: unknown, init?: { body?: string }) => Promise<Response>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function answerWith(gotJson: unknown) {
  return (harnessSource: string) => {
    const results = [
      {
        index: 0,
        status: "ok",
        elapsed_ms: 10,
        got_json: gotJson,
        got_repr: JSON.stringify(gotJson),
      },
    ];
    return Promise.resolve(
      judge0Response({
        stdout: harnessStdout(
          JSON.stringify({ results, userStdout: "" }),
          extractNonce(harnessSource),
        ),
        status: { id: 3, description: "Accepted" },
      }),
    );
  };
}

const passingRun = answerWith([0, 1]);

function httpFailure(statusCode: number, errorType: string): DependencyError {
  return new DependencyError({
    dependency: "judge0",
    operation: "submit",
    errorType,
    message: `Judge0 API error: ${statusCode}`,
    statusCode,
  });
}

/** Runner failures that AC-M1a lists, as the Judge0 stub produces them. */
const RUNNER_FAILURES: Array<[string, () => void]> = [
  ["a 401 answer", () => mockSubmit.mockRejectedValue(httpFailure(401, "auth_rejected"))],
  ["a 403 answer", () => mockSubmit.mockRejectedValue(httpFailure(403, "auth_rejected"))],
  ["a 429 answer", () => mockSubmit.mockRejectedValue(httpFailure(429, "rate_limited"))],
  ["a 500 answer", () => mockSubmit.mockRejectedValue(httpFailure(500, "http_error"))],
  ["a 503 answer", () => mockSubmit.mockRejectedValue(httpFailure(503, "http_error"))],
  [
    "a network failure",
    () =>
      mockSubmit.mockRejectedValue(
        Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:443"), { code: "ECONNREFUSED" }),
      ),
  ],
  [
    "a timeout",
    () => mockSubmit.mockRejectedValue(new DOMException("The operation was aborted", "AbortError")),
  ],
  [
    "a response in the wrong shape",
    () =>
      mockSubmit.mockRejectedValue(
        new DependencyError({
          dependency: "judge0",
          operation: "submit",
          errorType: "invalid_response",
          message: "Judge0 returned an invalid response.",
        }),
      ),
  ],
  [
    "an open breaker",
    () =>
      mockSubmit.mockRejectedValue(
        new DependencyError({
          dependency: "judge0",
          operation: "execute",
          errorType: "circuit_open",
          message: "Circuit breaker for judge0 is open. Requests are being rejected.",
        }),
      ),
  ],
  [
    "a Judge0 internal error (status 13)",
    () =>
      mockSubmit.mockResolvedValue(
        judge0Response({ status: { id: 13, description: "Internal Error" } }),
      ),
  ],
  [
    "a Judge0 exec format error (status 14)",
    () =>
      mockSubmit.mockResolvedValue(
        judge0Response({ status: { id: 14, description: "Exec Format Error" } }),
      ),
  ],
  [
    "harness output with no result markers",
    () =>
      mockSubmit.mockResolvedValue(
        judge0Response({ stdout: "garbage", status: { id: 3, description: "Accepted" } }),
      ),
  ],
  [
    "harness output that fails validation",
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
];

describe("room runs and runner failures (AC-M1a, AC-M1b)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockSubmit.mockReset();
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

  interface SetupOptions {
    store?: MemoryRoomStore;
    submissionLimit?: number;
    executionStaleMs?: number;
    judge0Client?: SocketIODeps["judge0Client"];
  }

  async function setup(opts: SetupOptions = {}) {
    const store = opts.store ?? new MemoryRoomStore();
    const room = await createRoomHandle(store, "collaboration");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      if (opts.submissionLimit !== undefined) draft.submissionLimit = opts.submissionLimit;
      if (opts.executionStaleMs !== undefined) draft.executionStaleMs = opts.executionStaleMs;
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
      judge0Client: opts.judge0Client ?? { submit: mockSubmit },
      dailyLimit: 100,
    });

    const alice = createTestClient(server.port, room.roomCode);
    clients.push(alice);
    await waitForEvent(alice, "connect");
    const joined = waitForEvent(alice, SocketEvents.USER_JOINED);
    alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joined;
    return { room, alice, port: server.port };
  }

  /** Sends 1 run and waits for its error, its result or a refusal by the middleware. */
  async function runOnce(
    client: ClientSocket,
    event: string = SocketEvents.CODE_RUN,
  ): Promise<
    | { kind: "error"; payload: ExecutionError }
    | { kind: "result"; payload: RunResult }
    | { kind: "rejected"; payload: { reason: string } }
  > {
    type Answer = Awaited<ReturnType<typeof runOnce>>;
    const answer = new Promise<Answer>((resolve) => {
      const onError = (payload: ExecutionError) => finish({ kind: "error", payload });
      const onResult = (payload: RunResult) => finish({ kind: "result", payload });
      const onRejected = (payload: { reason: string }) => finish({ kind: "rejected", payload });
      function finish(value: Answer) {
        client.off(SocketEvents.EXECUTION_ERROR, onError);
        client.off(SocketEvents.EXECUTION_RESULT, onResult);
        client.off(SocketEvents.EVENT_REJECTED, onRejected);
        resolve(value);
      }
      client.on(SocketEvents.EXECUTION_ERROR, onError);
      client.on(SocketEvents.EXECUTION_RESULT, onResult);
      client.on(SocketEvents.EVENT_REJECTED, onRejected);
    });
    client.emit(event);
    return answer;
  }

  async function expectUnlocked(room: RoomHandle): Promise<void> {
    await vi.waitFor(async () => {
      expect((await room.read()).executionInProgress).toBe(false);
    });
  }

  async function dailyRunsUsed(): Promise<number> {
    return (await globalCounters.getStore().getUsageSnapshot()).judge0;
  }

  describe("a run that ends with the runner error doesn't count (AC-M1a)", () => {
    it.each(
      RUNNER_FAILURES,
    )("leaves submissionsUsed unchanged after %s", async (_label, arrange) => {
      const { room, alice } = await setup();
      const before = (await room.read()).submissionsUsed;
      arrange();

      const answer = await runOnce(alice);

      expect(answer.kind).toBe("error");
      expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
      await expectUnlocked(room);
      expect((await room.read()).submissionsUsed).toBe(before);
    });

    it("leaves submissionsUsed unchanged after a Submit that ends with the runner error", async () => {
      const { room, alice } = await setup();
      mockSubmit.mockRejectedValue(httpFailure(502, "http_error"));

      const answer = await runOnce(alice, SocketEvents.CODE_SUBMIT);

      expect(answer.kind).toBe("error");
      expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
      await expectUnlocked(room);
      expect((await room.read()).submissionsUsed).toBe(0);
    });

    it("gives the room run back without giving back the site's daily run", async () => {
      const { room, alice } = await setup();
      mockSubmit.mockRejectedValue(httpFailure(500, "http_error"));

      await runOnce(alice);
      await expectUnlocked(room);

      expect((await room.read()).submissionsUsed).toBe(0);
      expect(await dailyRunsUsed()).toBe(1);
    });

    it("accepts N + 1 runs in a row that each end with the runner error, with a room limit of N", async () => {
      const limit = 2;
      const { room, alice } = await setup({ submissionLimit: limit });
      mockSubmit.mockRejectedValue(httpFailure(503, "http_error"));

      for (let i = 0; i < limit + 1; i++) {
        const answer = await runOnce(alice);
        expect(answer.kind).toBe("error");
        expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
        await expectUnlocked(room);
      }

      expect(mockSubmit).toHaveBeenCalledTimes(limit + 1);
      expect((await room.read()).submissionsUsed).toBe(0);

      // The room still has its full limit for runs that reach the user's code.
      mockSubmit.mockReset().mockImplementation(passingRun);
      const answer = await runOnce(alice);
      expect(answer.kind).toBe("result");
      expect((await room.read()).submissionsUsed).toBe(1);
    });

    it("keeps the run counted when the store write that ends it fails", async () => {
      const store = new MemoryRoomStore();
      const { room, alice } = await setup({ store });
      const updates = vi.spyOn(store, "update");
      mockSubmit.mockImplementation(async () => {
        // The next room write after the Judge0 call is the one that ends the run.
        updates.mockRejectedValueOnce(new Error("store down"));
        throw httpFailure(500, "http_error");
      });

      const answer = await runOnce(alice);

      // R-5: the requester still gets an answer.
      expect(answer.kind).toBe("error");
      expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
      expect((await room.read()).submissionsUsed).toBe(1);
    });

    it("gives the run back when a claim renewal failed in the store and the end write succeeds", async () => {
      const staleMs = 900;
      const store = new MemoryRoomStore();
      const { room, alice } = await setup({ store, executionStaleMs: staleMs });
      const updates = vi.spyOn(store, "update");
      let release: (() => void) | undefined;
      mockSubmit.mockImplementation(
        (source: string) =>
          new Promise((resolve) => {
            release = () => resolve(passingRun(source));
          }),
      );
      const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      const answer = runOnce(alice);
      await started;
      await vi.waitFor(() => expect(mockSubmit).toHaveBeenCalled());

      updates.mockRejectedValueOnce(new Error("store down"));
      const failedAt = updates.mock.calls.length;
      await vi.waitFor(() => expect(updates.mock.calls.length).toBeGreaterThan(failedAt), {
        timeout: staleMs * 2,
      });
      release?.();

      const outcome = await answer;
      expect(outcome.kind).toBe("error");
      expect((outcome.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
      await expectUnlocked(room);
      expect((await room.read()).submissionsUsed).toBe(0);
    });
  });

  describe("a result of the user's code still counts 1 (AC-M1a)", () => {
    const USER_RESULTS: Array<[string, () => void, "result" | string]> = [
      ["a pass", () => mockSubmit.mockImplementation(passingRun), "result"],
      ["a fail", () => mockSubmit.mockImplementation(answerWith([9, 9])), "result"],
      [
        "a compile error",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({
              stderr: "SyntaxError: invalid syntax",
              status: { id: 6, description: "Compilation Error" },
            }),
          ),
        ExecutionErrorType.COMPILATION_ERROR,
      ],
      [
        "a runtime error",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({
              stderr: "ZeroDivisionError: division by zero",
              status: { id: 11, description: "Runtime Error (NZEC)" },
            }),
          ),
        ExecutionErrorType.RUNTIME_ERROR,
      ],
      [
        "a time limit",
        () =>
          mockSubmit.mockResolvedValue(
            judge0Response({ status: { id: 5, description: "Time Limit Exceeded" } }),
          ),
        ExecutionErrorType.TIMEOUT,
      ],
      [
        "an output limit",
        () =>
          mockSubmit.mockImplementation((source: string) =>
            Promise.resolve(
              judge0Response({
                stdout: harnessStdout(
                  JSON.stringify({
                    results: [],
                    userStdout: "x".repeat(EXECUTION_OUTPUT_LIMITS.HARNESS_PAYLOAD_CHARS + 10),
                  }),
                  extractNonce(source),
                ),
                status: { id: 3, description: "Accepted" },
              }),
            ),
          ),
        ExecutionErrorType.OUTPUT_LIMIT,
      ],
    ];

    it.each(USER_RESULTS)("counts %s", async (_label, arrange, expected) => {
      const { room, alice } = await setup();
      arrange();

      const answer = await runOnce(alice);

      if (expected === "result") {
        expect(answer.kind).toBe("result");
      } else {
        expect(answer.kind).toBe("error");
        expect((answer.payload as ExecutionError).errorType).toBe(expected);
      }
      await expectUnlocked(room);
      expect((await room.read()).submissionsUsed).toBe(1);
    });

    it("still refuses a run once N results of the user's code used the room limit", async () => {
      const limit = 2;
      const { room, alice } = await setup({ submissionLimit: limit });
      // 1 runner failure in between doesn't count.
      mockSubmit
        .mockImplementationOnce(passingRun)
        .mockRejectedValueOnce(httpFailure(500, "http_error"))
        .mockImplementationOnce(passingRun);

      expect((await runOnce(alice)).kind).toBe("result");
      expect((await runOnce(alice)).kind).toBe("error");
      await expectUnlocked(room);
      expect((await runOnce(alice)).kind).toBe("result");
      const refused = await runOnce(alice);

      expect(refused.kind).toBe("rejected");
      expect((await room.read()).submissionsUsed).toBe(limit);
      expect(mockSubmit).toHaveBeenCalledTimes(3);
    });
  });

  describe("a breaker that would refuse the call skips Judge0 and the daily run (AC-M1b)", () => {
    it.each([
      ["Run", SocketEvents.CODE_RUN],
      ["Submit", SocketEvents.CODE_SUBMIT],
    ])("ends a %s with the runner error at once when wouldReject is true", async (_label, event) => {
      const judge0Client = { submit: mockSubmit, wouldReject: vi.fn(() => true) };
      const { room, alice } = await setup({ judge0Client });
      mockSubmit.mockImplementation(passingRun);

      const answer = await runOnce(alice, event);

      expect(answer.kind).toBe("error");
      expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
      expect((answer.payload as ExecutionError).errorType).toBe(
        ExecutionErrorType.RUNNER_UNAVAILABLE,
      );
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(await dailyRunsUsed()).toBe(0);
      await expectUnlocked(room);
      expect((await room.read()).submissionsUsed).toBe(0);
    });

    it("sends the runner error to everyone in the room", async () => {
      const judge0Client = { submit: mockSubmit, wouldReject: () => true };
      const { room, alice, port } = await setup({ judge0Client });
      const bob = createTestClient(port, room.roomCode);
      clients.push(bob);
      await waitForEvent(bob, "connect");
      const bobJoined = waitForEvent(bob, SocketEvents.USER_JOINED);
      bob.emit(SocketEvents.USER_JOIN, { displayName: "Bob" });
      await bobJoined;
      const bobError = waitForEvent<ExecutionError>(bob, SocketEvents.EXECUTION_ERROR);

      await runOnce(alice);

      expect((await bobError).message).toBe(RUNNER_UNAVAILABLE);
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it("runs normally when wouldReject is false", async () => {
      const judge0Client = { submit: mockSubmit, wouldReject: () => false };
      const { alice } = await setup({ judge0Client });
      mockSubmit.mockImplementation(passingRun);

      const answer = await runOnce(alice);

      expect(answer.kind).toBe("result");
      expect(await dailyRunsUsed()).toBe(1);
    });

    describe("with the real Judge0 client", () => {
      const RESET_MS = 60;

      function acceptedBody(source: string): Response {
        return new Response(
          JSON.stringify(
            judge0Response({
              stdout: harnessStdout(
                JSON.stringify({
                  results: [
                    {
                      index: 0,
                      status: "ok",
                      elapsed_ms: 10,
                      got_json: [0, 1],
                      got_repr: "[0, 1]",
                    },
                  ],
                  userStdout: "",
                }),
                extractNonce(source),
              ),
              status: { id: 3, description: "Accepted" },
            }),
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      function realClient(resetMs: number) {
        return createJudge0Client(
          createTestConfig({
            JUDGE0_CB_FAILURE_THRESHOLD: 1,
            JUDGE0_CB_RESET_TIMEOUT_MS: resetMs,
          }),
        );
      }

      it("skips the call and the daily run while the breaker is open", async () => {
        const fetchMock = vi.fn<FetchStub>(async () => new Response("down", { status: 503 }));
        vi.stubGlobal("fetch", fetchMock);
        const client = realClient(60_000);
        await client.submit("print(1)", 1000).catch(() => undefined);
        expect(client.getCircuitState()).toBe("open");
        fetchMock.mockClear();
        const { room, alice } = await setup({ judge0Client: client });

        const answer = await runOnce(alice);

        expect(answer.kind).toBe("error");
        expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(await dailyRunsUsed()).toBe(0);
        await expectUnlocked(room);
        expect((await room.read()).submissionsUsed).toBe(0);
      });

      it("skips the call and the daily run while a half open trial runs", async () => {
        const fetchMock = vi.fn<FetchStub>(async () => new Response("down", { status: 503 }));
        vi.stubGlobal("fetch", fetchMock);
        const client = realClient(RESET_MS);
        await client.submit("print(1)", 1000).catch(() => undefined);
        await sleep(RESET_MS * 2);
        expect(client.getCircuitState()).toBe("half_open");

        // The trial call is held in flight.
        fetchMock.mockClear();
        let releaseTrial: (() => void) | undefined;
        fetchMock.mockImplementation(
          (_url: unknown, init?: { body?: string }) =>
            new Promise<Response>((resolve) => {
              releaseTrial = () => resolve(acceptedBody(String(init?.body ?? "")));
            }),
        );
        const trial = client.submit("print(1)", 1000).catch(() => undefined);
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const { room, alice } = await setup({ judge0Client: client });

        const answer = await runOnce(alice);

        expect(answer.kind).toBe("error");
        expect((answer.payload as ExecutionError).message).toBe(RUNNER_UNAVAILABLE);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(await dailyRunsUsed()).toBe(0);
        await expectUnlocked(room);
        expect((await room.read()).submissionsUsed).toBe(0);

        releaseTrial?.();
        await trial;
      });
    });
  });
});

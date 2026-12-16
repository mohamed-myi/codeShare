import { Writable } from "node:stream";
import type { HintDonePayload, HintErrorPayload, HintPendingPayload } from "@codeshare/shared";
import { SocketEvents, TIMEOUTS } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { OperationLimiter } from "../../lib/operationLimiter.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const mockFindHintsByProblemId = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockFindProblemById = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn().mockResolvedValue(null),
  },
  problemRepository: {
    findById: mockFindProblemById,
    findAll: vi.fn().mockResolvedValue([]),
  },
  hintRepository: {
    findByProblemId: mockFindHintsByProblemId,
  },
}));

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: vi.fn(),
  },
}));

vi.mock("../../services/HintService.js", () => ({
  hintService: {
    getStoredHint: vi.fn(),
    buildLLMMessages: vi.fn().mockReturnValue([
      { role: "system", content: "system" },
      { role: "user", content: "user" },
    ]),
    sanitizeLLMHint: vi.fn((text: string) => text),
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

const VALID_UUID = "00000000-0000-4000-8000-000000000001";

// Each test arranges and reads its room through this store.
function pureStore() {
  return wrapStoreForPurity(new MemoryRoomStore());
}
const OTHER_UUID = "00000000-0000-4000-8000-000000000002";

describe("Hint handler guards", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  beforeEach(() => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
  });

  async function setup() {
    const store = pureStore();
    const room = await createRoomHandle(store, "collaboration");

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, { roomStore: store });

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    const joinP = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joinP;

    return { room, client, server };
  }

  it("rejects hint request when no problem is selected", async () => {
    const { client } = await setup();

    const error = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("Select a problem to request hints.");
  });

  it("rejects hint request when hints are exhausted", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 2;
      draft.hintLimit = 2;
    });

    const error = waitForEvent<HintErrorPayload>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("No more hints available.");
    // The rejection comes from a committed check.
    expect(payload.stateVersion).toBe((await room.read()).version);
  });

  it("rejects hint request when execution is in progress", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.executionInProgress = true;
    });

    const error = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("Cannot request hints while code is executing.");
  });

  it("rejects hint request when a pending request exists", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.pendingHintRequest = {
        requestedBy: "someone",
        requestedAt: new Date().toISOString(),
        requestId: "request-1",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      };
    });

    const error = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("A hint request is already pending.");
  });

  it("rejects hint request when hint is currently streaming", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.hintStreaming = true;
    });

    const error = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("A hint is currently being delivered.");
  });

  it("ignores an execution flag older than the stale limit", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.executionInProgress = true;
      draft.executionStartedAt = new Date(Date.now() - draft.executionStaleMs - 1_000);
      draft.pendingHintRequest = {
        requestedBy: "someone",
        requestedAt: new Date().toISOString(),
        requestId: "request-1",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      };
    });

    const error = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await error;

    expect(payload.message).toBe("A hint request is already pending.");
  });

  it("ignores a hint streaming flag older than the stale limit", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.hintStreaming = true;
      draft.hintStreamStartedAt = new Date(Date.now() - draft.hintStreamStaleMs - 1_000);
    });
    mockFindHintsByProblemId.mockResolvedValueOnce([
      { id: "h1", problemId: VALID_UUID, hintText: "Use a hash map", orderIndex: 1 },
    ]);

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await doneP;

    expect(payload.fullHint).toBe("Use a hash map");
  });
});

describe("Hint handler - single user stored hint delivery", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
    mockFindHintsByProblemId.mockReset();
  });

  beforeEach(() => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
  });

  async function setup() {
    const store = pureStore();
    const room = await createRoomHandle(store, "collaboration");

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, { roomStore: store });

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    const joinP = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joinP;

    return { room, client, server };
  }

  it("delivers stored hint directly when single user requests", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([
      { id: "h1", problemId: VALID_UUID, hintText: "Use a hash map", orderIndex: 1 },
      { id: "h2", problemId: VALID_UUID, hintText: "Consider two pointers", orderIndex: 2 },
    ]);

    const chunks: unknown[] = [];
    client.on(SocketEvents.HINT_CHUNK, (data: unknown) => chunks.push(data));

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await doneP;

    expect(payload.fullHint).toBe("Use a hash map");
    expect(payload.hintsRemaining).toBe(1);
    expect((await room.read()).hintsUsed).toBe(1);
    expect(payload.stateVersion).toBe((await room.read()).version);
    expect(payload.problemId).toBe(VALID_UUID);
    expect(chunks).toHaveLength(0);
  });

  it("calculates hintsRemaining correctly with prior usage", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 1;
      draft.hintLimit = 3;
    });

    mockFindHintsByProblemId.mockResolvedValue([
      { id: "h1", problemId: VALID_UUID, hintText: "First hint", orderIndex: 1 },
      { id: "h2", problemId: VALID_UUID, hintText: "Second hint", orderIndex: 2 },
      { id: "h3", problemId: VALID_UUID, hintText: "Third hint", orderIndex: 3 },
    ]);

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await doneP;

    expect(payload.fullHint).toBe("Second hint");
    expect(payload.hintsRemaining).toBe(1);
    expect((await room.read()).hintsUsed).toBe(2);
  });

  it("rejects a second request during the cooldown window", async () => {
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 3;
    });

    mockFindHintsByProblemId.mockResolvedValue([
      { id: "h1", problemId: VALID_UUID, hintText: "First hint", orderIndex: 1 },
      { id: "h2", problemId: VALID_UUID, hintText: "Second hint", orderIndex: 2 },
    ]);

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    await doneP;

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Please wait a few seconds before requesting another hint.");
    expect((await room.read()).hintsUsed).toBe(1);
  });
});

const mockProblem = {
  id: VALID_UUID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy" as const,
  category: "Arrays & Hashing",
  description: "Given an array of integers...",
  constraints: ["2 <= nums.length <= 10^4"],
  solution: null,
  timeLimitMs: 5000,
  source: "curated" as const,
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

describe("Hint handler - single user LLM streaming fallback", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
    mockFindHintsByProblemId.mockReset();
    mockFindProblemById.mockReset();
  });

  beforeEach(() => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
  });

  async function* mockStream(chunks: string[]): AsyncGenerator<string> {
    for (const chunk of chunks) yield chunk;
  }

  type TestGroqClient = NonNullable<SocketIODeps["groqClient"]>;
  type StreamCompletion = TestGroqClient["streamCompletion"];

  function createMockGroqClient(stream: AsyncGenerator<string>) {
    return {
      streamCompletion: vi.fn<StreamCompletion>().mockReturnValue(stream),
    };
  }

  async function setup(opts?: {
    groqClient?: TestGroqClient;
    enableLLMHintFallback?: boolean;
    enableImportedProblemHints?: boolean;
    ipRateLimiter?: RateLimitConsumer;
    llmDailyLimit?: number;
    llmLimiter?: OperationLimiter;
    hintCooldownMs?: number;
  }) {
    const store = pureStore();
    const room = await createRoomHandle(store, "collaboration");

    const server = await createTestServer();
    cleanup = server.cleanup;

    // Yjs doc with some code content for LLM prompt context
    const doc = new Y.Doc();
    doc.getText("monaco").insert(0, "def twoSum(nums, target): pass");
    const getDoc = (_roomCode: string) => doc;

    setupSocketIO(server.io, logger, {
      roomStore: store,
      roomDocs: roomDocsFrom(getDoc),
      groqClient: opts?.groqClient,
      enableLLMHintFallback: opts?.enableLLMHintFallback,
      enableImportedProblemHints: opts?.enableImportedProblemHints,
      ipRateLimiter: opts?.ipRateLimiter,
      llmDailyLimit: opts?.llmDailyLimit,
      operationLimiters: { llm: opts?.llmLimiter },
      hintCooldownMs: opts?.hintCooldownMs,
    });

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    const joinP = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joinP;

    return { room, client, server, doc };
  }

  it("delivers a validated LLM hint when stored hints are exhausted", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Hello", " world"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    // No stored hints -- triggers LLM fallback
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const chunks: { text: string }[] = [];
    client.on(SocketEvents.HINT_CHUNK, (data: { text: string }) => chunks.push(data));

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    const result = await doneP;

    expect(result.fullHint).toBe("Hello world");
    expect(result.hintsRemaining).toBe(1);
    expect((await room.read()).hintsUsed).toBe(1);
    expect((await room.read()).hintStreaming).toBe(false);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks.map((c) => c.text).join("")).toBe("Hello world");
  });

  it("delivers a validated LLM hint for imported problems in solo rooms", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Normalize the input first."]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      enableImportedProblemHints: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue({
      ...mockProblem,
      source: "user_submitted",
      sourceUrl: "https://leetcode.com/problems/two-sum/",
    });

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await doneP;

    expect(payload.fullHint).toBe("Normalize the input first.");
    expect((await room.read()).hintsUsed).toBe(1);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("emits HINT_ERROR when LLM streaming fails", async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield ""; // biome requires yield in generators
      throw new Error("Groq API error: 500");
    }
    const mockGroqClient = createMockGroqClient(failingStream());
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Failed to generate hint. Please try again.");
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("maps policy-blocked stream errors to the blocked output message", async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield "";
      throw new Error("Generated solution included code");
    }
    const mockGroqClient = createMockGroqClient(failingStream());
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Generated hint was blocked by the output policy.");
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("logs a structured failure reason when output policy blocks a hint", async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield "";
      throw new Error("Generated solution included code");
    }
    const mockGroqClient = createMockGroqClient(failingStream());
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    await errorP;

    await new Promise((resolve) => logger.flush(resolve));
    const hintFailure = parseLogEntries(logChunks).find(
      (entry) => entry.event === "hint_stream_failed",
    );

    expect(hintFailure).toBeDefined();
    expect(hintFailure?.failure_reason).toBe("output_policy");
  });

  it("logs Groq dependency metadata when hint streaming fails", async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield "";
      throw Object.assign(new Error("Groq API error: 429"), {
        dependency: "groq",
        operation: "stream_completion",
        errorType: "http_error",
        statusCode: 429,
        isTimeout: false,
      });
    }
    const mockGroqClient = createMockGroqClient(failingStream());
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    await errorP;

    await new Promise((resolve) => logger.flush(resolve));
    const hintFailure = parseLogEntries(logChunks).find(
      (entry) => entry.event === "hint_stream_failed",
    );

    expect(hintFailure).toBeDefined();
    expect(hintFailure).toMatchObject({
      dependency: "groq",
      operation: "stream_completion",
      error_type: "http_error",
      status_code: 429,
      is_timeout: false,
    });
  });

  it("emits HINT_ERROR when groqClient is not configured and fallback is needed", async () => {
    // No groqClient passed to setup
    const { room, client } = await setup({ enableLLMHintFallback: true });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("AI hint fallback is unavailable because Groq is not configured.");
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("rejects fallback when the problem lookup returns null", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Hello"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(null);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Problem not found.");
    expect((await room.read()).hintsUsed).toBe(0);
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
  });

  it("rejects fallback when llm hint fallback is disabled", async () => {
    const { room, client } = await setup({ enableLLMHintFallback: false });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("No more curated hints available for this problem.");
  });

  it("rejects fallback when the global LLM daily limit is reached", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Hello"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      llmDailyLimit: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Daily AI hint limit reached. Please try again tomorrow.");
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
  });

  it("rejects fallback when the IP limiter denies the request", async () => {
    const ipRateLimiter = {
      clear: vi.fn(),
      consume: vi.fn((bucket: string) => {
        if (bucket === "llm-hint") {
          return { allowed: false, retryAfterSeconds: 42 };
        }
        return { allowed: true, retryAfterSeconds: 0 };
      }),
    } satisfies RateLimitConsumer;
    const mockGroqClient = createMockGroqClient(mockStream(["Hello"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      ipRateLimiter,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("Too many hint requests. Try again in 1 minute.");
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
  });

  it("rejects fallback when the IP limiter fails", async () => {
    const ipRateLimiter: RateLimitConsumer = {
      consume: (bucket: string) =>
        bucket === "llm-hint"
          ? Promise.reject(new Error("redis unavailable"))
          : Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
    };
    const mockGroqClient = createMockGroqClient(mockStream(["Hello"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      ipRateLimiter,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("AI hints are unavailable right now. Try again shortly.");
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
  });

  it("rejects LLM hint when per-room LLM call limit is reached", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Hello"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
      draft.llmCallsUsed = 15; // At the default limit

      mockFindHintsByProblemId.mockResolvedValue([]);
    });
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("AI hint limit for this room has been reached.");
    expect((await room.read()).hintsUsed).toBe(0);
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
  });

  it("increments llmCallsUsed on successful LLM hint delivery", async () => {
    const mockGroqClient = createMockGroqClient(mockStream(["Valid hint"]));
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
      draft.llmCallsUsed = 0;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    client.emit(SocketEvents.HINT_REQUEST);
    await doneP;

    expect((await room.read()).llmCallsUsed).toBe(1);
  });

  it("refunds the reserved hint when the LLM stream fails", async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield "partial";
      throw new Error("stream broke");
    }
    const { room, client } = await setup({
      groqClient: createMockGroqClient(failingStream()),
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 2;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    await errorP;

    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).llmCallsUsed).toBe(0);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("a stale stream still counts toward the hint limit", async () => {
    const { room, client } = await setup({
      groqClient: createMockGroqClient(mockStream(["Hello"])),
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 1;
      draft.startHintStream({
        problemId: VALID_UUID,
        hintIndex: 0,
        llmCallLimit: 15,
        claim: "stale",
      });
      draft.hintStreamStartedAt = new Date(Date.now() - draft.hintStreamStaleMs - 1_000);
    });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);

    expect((await errorP).message).toBe("No more hints available.");
    expect((await room.read()).hintsUsed).toBe(1);
  });

  it("a late stream sends its hint but doesn't record it or clear the newer claim", async () => {
    let releaseStream!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    async function* slowStream(): AsyncGenerator<string> {
      await gate;
      yield "Late hint";
    }
    const mockGroqClient = createMockGroqClient(slowStream());
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);

    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(mockGroqClient.streamCompletion).toHaveBeenCalled());
    const takeover = await room.edit((draft) => {
      draft.hintStreamStartedAt = new Date(Date.now() - draft.hintStreamStaleMs - 1_000);
      return draft.startHintStream({
        problemId: VALID_UUID,
        hintIndex: 1,
        llmCallLimit: 15,
        claim: "newer",
      });
    });
    if (!takeover.ok) throw new Error("takeover blocked");
    const newer = takeover.claim;
    const doneP = waitForEvent<HintDonePayload>(client, SocketEvents.HINT_DONE);
    releaseStream();

    expect((await doneP).fullHint).toBe("Late hint");
    expect((await room.read()).hintStreamClaim).toBe(newer);
    expect((await room.read()).hintStreaming).toBe(true);
    expect((await room.read()).hintHistory).toEqual([]);
    expect((await room.read()).hintsUsed).toBe(2);
  });

  async function startTwoGatedRequests(client: ClientSocket): Promise<{
    done: HintDonePayload[];
    errors: string[];
  }> {
    let releaseProblem!: () => void;
    const problemGate = new Promise<void>((resolve) => {
      releaseProblem = resolve;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockImplementation(() => problemGate.then(() => mockProblem));
    const done: HintDonePayload[] = [];
    const errors: string[] = [];
    client.on(SocketEvents.HINT_DONE, (payload: HintDonePayload) => done.push(payload));
    client.on(SocketEvents.HINT_ERROR, (payload: { message: string }) =>
      errors.push(payload.message),
    );

    client.emit(SocketEvents.HINT_REQUEST);
    client.emit(SocketEvents.HINT_REQUEST);
    // Both requests passed the early checks and wait on the problem lookup.
    await vi.waitFor(() => expect(mockFindProblemById).toHaveBeenCalledTimes(2));
    releaseProblem();
    return { done, errors };
  }

  it("2 queued requests with 1 hint left produce 1 stream", async () => {
    const mockGroqClient = {
      streamCompletion: vi.fn<StreamCompletion>(() => mockStream(["Only hint"])),
    };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      llmLimiter: new OperationLimiter({ name: "llm", maxInFlight: 1, maxQueue: 5 }),
      hintCooldownMs: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 1;
    });

    const { done, errors } = await startTwoGatedRequests(client);
    await vi.waitFor(() => expect(done.length + errors.length).toBe(2));

    expect(mockGroqClient.streamCompletion).toHaveBeenCalledTimes(1);
    expect(done.map((payload) => payload.hintsRemaining)).toEqual([0]);
    expect(errors).toEqual(["No more hints available."]);
    expect((await room.read()).hintsUsed).toBe(1);
  });

  it("2 queued requests with 1 LLM call left produce 1 stream", async () => {
    const mockGroqClient = {
      streamCompletion: vi.fn<StreamCompletion>(() => mockStream(["Only hint"])),
    };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      llmLimiter: new OperationLimiter({ name: "llm", maxInFlight: 1, maxQueue: 5 }),
      hintCooldownMs: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.llmCallsUsed = 14;
    });

    const { done, errors } = await startTwoGatedRequests(client);
    await vi.waitFor(() => expect(done.length + errors.length).toBe(2));

    expect(mockGroqClient.streamCompletion).toHaveBeenCalledTimes(1);
    expect(done).toHaveLength(1);
    expect(errors).toEqual(["AI hint limit for this room has been reached."]);
    expect((await room.read()).llmCallsUsed).toBe(15);
  });

  it("2 parallel requests never run 2 streams at once", async () => {
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    async function* gatedStream(): AsyncGenerator<string> {
      await streamGate;
      yield "Only hint";
    }
    const mockGroqClient = { streamCompletion: vi.fn<StreamCompletion>(() => gatedStream()) };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      llmLimiter: new OperationLimiter({ name: "llm", maxInFlight: 2, maxQueue: 5 }),
      hintCooldownMs: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
    });

    const { done, errors } = await startTwoGatedRequests(client);
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    releaseStream();
    await vi.waitFor(() => expect(done).toHaveLength(1));

    expect(mockGroqClient.streamCompletion).toHaveBeenCalledTimes(1);
    expect(done).toHaveLength(1);
    expect(errors).toEqual(["A hint is currently being delivered."]);
    expect((await room.read()).hintsUsed).toBe(1);
  });

  it("2 parallel requests with 1 stored hint left deliver it once", async () => {
    let releaseHints!: () => void;
    const hintsGate = new Promise<void>((resolve) => {
      releaseHints = resolve;
    });
    mockFindHintsByProblemId.mockImplementation(() =>
      hintsGate.then(() => [
        { id: "h1", problemId: VALID_UUID, hintText: "Stored hint", orderIndex: 1 },
      ]),
    );
    const { room, client } = await setup({ hintCooldownMs: 0 });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 1;
    });
    const done: HintDonePayload[] = [];
    const errors: string[] = [];
    client.on(SocketEvents.HINT_DONE, (payload: HintDonePayload) => done.push(payload));
    client.on(SocketEvents.HINT_ERROR, (payload: { message: string }) =>
      errors.push(payload.message),
    );

    client.emit(SocketEvents.HINT_REQUEST);
    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(mockFindHintsByProblemId).toHaveBeenCalledTimes(2));
    releaseHints();
    await vi.waitFor(() => expect(done.length + errors.length).toBe(2));

    expect(done.map((payload) => payload.hintsRemaining)).toEqual([0]);
    expect(errors).toEqual(["No more hints available."]);
    expect((await room.read()).hintsUsed).toBe(1);
    expect((await room.read()).hintHistory).toEqual(["Stored hint"]);
  });

  function collectHintEvents(client: ClientSocket) {
    const done: HintDonePayload[] = [];
    const errors: string[] = [];
    client.on(SocketEvents.HINT_DONE, (payload: HintDonePayload) => done.push(payload));
    client.on(SocketEvents.HINT_ERROR, (payload: { message: string }) =>
      errors.push(payload.message),
    );
    return { done, errors };
  }

  function storedHintRow(n: number) {
    return { id: `h${n}`, problemId: VALID_UUID, hintText: `Hint ${n}`, orderIndex: n };
  }

  it("refunds the claim and sends 1 error when the quota reserve throws", async () => {
    const reserveSpy = vi
      .spyOn(globalCounters, "reserveLLMCall")
      .mockRejectedValueOnce(new Error("counter store down"));
    onTestFinished(() => reserveSpy.mockRestore());
    const mockGroqClient = { streamCompletion: vi.fn<StreamCompletion>(() => mockStream(["Hi"])) };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      hintCooldownMs: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 2;
      draft.llmCallsUsed = 3;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);
    const { done, errors } = collectHintEvents(client);

    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(errors).toHaveLength(1));

    expect(errors).toEqual(["Failed to retrieve hint. Please try again."]);
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).llmCallsUsed).toBe(3);
    expect((await room.read()).hintStreaming).toBe(false);
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();

    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(done[0]?.fullHint).toBe("Hi");
    expect(errors).toHaveLength(1);
  });

  it("rejects a request whose problem changed while it waited on the limiter", async () => {
    const llmLimiter = new OperationLimiter({ name: "llm", maxInFlight: 1, maxQueue: 5 });
    const mockGroqClient = {
      streamCompletion: vi.fn<StreamCompletion>(() => mockStream(["Old hint"])),
    };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      llmLimiter,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
      draft.llmCallsUsed = 2;
    });
    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue(mockProblem);
    let releaseSlot!: () => void;
    const busySlot = llmLimiter.run(
      () =>
        new Promise<void>((resolve) => {
          releaseSlot = resolve;
        }),
    );
    const { done, errors } = collectHintEvents(client);

    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(llmLimiter.snapshot().queued).toBe(1));
    await room.edit((draft) => {
      draft.switchProblem(OTHER_UUID, 2);
    });
    releaseSlot();
    await busySlot;
    await vi.waitFor(() => expect(errors).toHaveLength(1));

    expect(errors).toEqual(["The problem changed before the hint was ready. Request a new hint."]);
    expect(done).toEqual([]);
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).hintHistory).toEqual([]);
    expect((await room.read()).llmCallsUsed).toBe(2);
    expect((await room.read()).hintStreaming).toBe(false);
  });

  it("rejects a stored hint whose problem changed during the lookup", async () => {
    let releaseHints!: () => void;
    const hintsGate = new Promise<void>((resolve) => {
      releaseHints = resolve;
    });
    mockFindHintsByProblemId.mockImplementation(() => hintsGate.then(() => [storedHintRow(1)]));
    const { room, client } = await setup();
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
    });
    const { done, errors } = collectHintEvents(client);

    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(mockFindHintsByProblemId).toHaveBeenCalled());
    await room.edit((draft) => {
      draft.switchProblem(OTHER_UUID, 2);
    });
    releaseHints();
    await vi.waitFor(() => expect(errors).toHaveLength(1));

    expect(errors).toEqual(["The problem changed before the hint was ready. Request a new hint."]);
    expect(done).toEqual([]);
    expect((await room.read()).hintsUsed).toBe(0);
    expect((await room.read()).hintHistory).toEqual([]);
  });

  it("2 overlapping stored-hint requests never deliver the same hint twice", async () => {
    let releaseHints!: () => void;
    const hintsGate = new Promise<void>((resolve) => {
      releaseHints = resolve;
    });
    mockFindHintsByProblemId.mockImplementation(() =>
      hintsGate.then(() => [storedHintRow(1), storedHintRow(2), storedHintRow(3)]),
    );
    const { room, client } = await setup({ hintCooldownMs: 0 });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 3;
    });
    const { done, errors } = collectHintEvents(client);

    client.emit(SocketEvents.HINT_REQUEST);
    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(mockFindHintsByProblemId).toHaveBeenCalledTimes(2));
    releaseHints();
    await vi.waitFor(() => expect(done.length + errors.length).toBe(2));

    expect(done.map((payload) => payload.fullHint)).toEqual(["Hint 1"]);
    expect(errors).toEqual(["That hint was already delivered. Request another hint."]);
    expect((await room.read()).hintsUsed).toBe(1);
    expect((await room.read()).hintHistory).toEqual(["Hint 1"]);
  });

  it("mixed stored and LLM requests with 1 hint left deliver 1 hint", async () => {
    let releaseHints!: () => void;
    const hintsGate = new Promise<void>((resolve) => {
      releaseHints = resolve;
    });
    mockFindHintsByProblemId
      .mockImplementationOnce(() => hintsGate.then(() => [storedHintRow(1)]))
      .mockImplementationOnce(() => hintsGate.then(() => []));
    mockFindProblemById.mockResolvedValue(mockProblem);
    const mockGroqClient = {
      streamCompletion: vi.fn<StreamCompletion>(() => mockStream(["LLM hint"])),
    };
    const { room, client } = await setup({
      groqClient: mockGroqClient,
      enableLLMHintFallback: true,
      hintCooldownMs: 0,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 1;
    });
    const { done, errors } = collectHintEvents(client);

    client.emit(SocketEvents.HINT_REQUEST);
    client.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(mockFindHintsByProblemId).toHaveBeenCalledTimes(2));
    releaseHints();
    await vi.waitFor(() => expect(done.length + errors.length).toBe(2));

    expect(done.map((payload) => payload.fullHint)).toEqual(["Hint 1"]);
    expect(errors).toEqual(["No more hints available."]);
    expect(mockGroqClient.streamCompletion).not.toHaveBeenCalled();
    expect((await room.read()).hintsUsed).toBe(1);
    expect((await room.read()).llmCallsUsed).toBe(0);
  });

  it("rejects llm hints for imported problems when imported fallback is disabled", async () => {
    const { room, client } = await setup({
      groqClient: createMockGroqClient(mockStream(["Hello"])),
      enableLLMHintFallback: true,
      enableImportedProblemHints: false,
    });
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintsUsed = 0;
      draft.hintLimit = 2;
    });

    mockFindHintsByProblemId.mockResolvedValue([]);
    mockFindProblemById.mockResolvedValue({
      ...mockProblem,
      source: "user_submitted",
      sourceUrl: "https://leetcode.com/problems/two-sum/",
    });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.HINT_ERROR);
    client.emit(SocketEvents.HINT_REQUEST);
    const payload = await errorP;

    expect(payload.message).toBe("AI hints for imported problems are disabled.");
  });
});

describe("Hint handler - two-user mutual consent flow", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
    mockFindHintsByProblemId.mockReset();
  });

  beforeEach(() => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
  });

  async function setup() {
    const store = pureStore();
    const room = await createRoomHandle(store, "collaboration");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 2;
    });

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, { roomStore: store });

    // User A (Alice)
    const clientA = createTestClient(server.port, room.roomCode);
    clients.push(clientA);
    await waitForEvent(clientA, "connect");
    const joinPA = waitForEvent<{ userId: string }>(clientA, SocketEvents.USER_JOINED);
    clientA.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    const aliceJoined = await joinPA;

    // User B (Bob)
    const clientB = createTestClient(server.port, room.roomCode);
    clients.push(clientB);
    await waitForEvent(clientB, "connect");
    const joinPB = waitForEvent<{ userId: string }>(clientB, SocketEvents.USER_JOINED);
    clientB.emit(SocketEvents.USER_JOIN, { displayName: "Bob" });
    const bobJoined = await joinPB;

    return { room, clientA, clientB, aliceId: aliceJoined.userId, bobId: bobJoined.userId };
  }

  it("emits HINT_PENDING to other user when requester sends HINT_REQUEST", async () => {
    const { room, clientA, clientB, aliceId } = await setup();

    // Listen for HINT_PENDING on Bob's socket
    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);

    // Alice should NOT receive HINT_PENDING
    let aliceReceivedPending = false;
    clientA.on(SocketEvents.HINT_PENDING, () => {
      aliceReceivedPending = true;
    });

    clientA.emit(SocketEvents.HINT_REQUEST);
    const payload = await pendingP;

    expect(payload.requestedBy).toBe(aliceId);
    expect(payload.displayName).toBe("Alice");
    expect(payload.hintsUsed).toBe(0);
    expect(payload.hintLimit).toBe(2);

    expect((await room.read()).pendingHintRequest).not.toBeNull();
    expect((await room.read()).pendingHintRequest?.requestedBy).toBe(aliceId);

    // Give a small window for any stray events
    await new Promise((r) => setTimeout(r, 100));
    expect(aliceReceivedPending).toBe(false);
  });

  it("syncs the requester with pending hint state via ROOM_SYNC", async () => {
    const { clientA, clientB, aliceId } = await setup();

    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    const roomSyncP = waitForEvent<{ pendingHintRequest: { requestedBy: string } | null }>(
      clientA,
      SocketEvents.ROOM_SYNC,
    );

    clientA.emit(SocketEvents.HINT_REQUEST);

    await pendingP;
    const syncPayload = await roomSyncP;

    expect(syncPayload.pendingHintRequest?.requestedBy).toBe(aliceId);
  });

  it("delivers hint when other user approves", async () => {
    const { room, clientA, clientB } = await setup();

    mockFindHintsByProblemId.mockResolvedValue([
      { id: "h1", problemId: VALID_UUID, hintText: "Use a hash map", orderIndex: 1 },
      { id: "h2", problemId: VALID_UUID, hintText: "Consider two pointers", orderIndex: 2 },
    ]);

    // Alice requests -> Bob receives HINT_PENDING
    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    const { requestId } = await pendingP;

    // Both users listen for HINT_DONE
    const donePA = waitForEvent<HintDonePayload>(clientA, SocketEvents.HINT_DONE);
    const donePB = waitForEvent<HintDonePayload>(clientB, SocketEvents.HINT_DONE);

    // Bob approves
    clientB.emit(SocketEvents.HINT_APPROVE, { requestId });

    const [resultA, resultB] = await Promise.all([donePA, donePB]);

    expect(resultA.fullHint).toBe("Use a hash map");
    expect(resultA.hintsRemaining).toBe(1);
    expect(resultB.fullHint).toBe("Use a hash map");
    expect(resultB.hintsRemaining).toBe(1);

    expect((await room.read()).pendingHintRequest).toBeNull();
    expect((await room.read()).hintsUsed).toBe(1);
  });

  it("denies hint when other user denies", async () => {
    const { room, clientA, clientB } = await setup();

    // Alice requests -> Bob receives HINT_PENDING
    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    const { requestId } = await pendingP;

    // Alice listens for HINT_DENIED
    const deniedP = waitForEvent(clientA, SocketEvents.HINT_DENIED);

    // Bob should NOT receive HINT_DENIED
    let bobReceivedDenied = false;
    clientB.on(SocketEvents.HINT_DENIED, () => {
      bobReceivedDenied = true;
    });

    // Bob denies
    clientB.emit(SocketEvents.HINT_DENY, { requestId });

    expect(await deniedP).toMatchObject({ reason: "declined" });

    expect((await room.read()).pendingHintRequest).toBeNull();
    expect((await room.read()).hintsUsed).toBe(0);

    // Give a small window for any stray events
    await new Promise((r) => setTimeout(r, 100));
    expect(bobReceivedDenied).toBe(false);
  });

  it("syncs the responder back to idle when a request is denied", async () => {
    const { clientA, clientB } = await setup();

    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    const { requestId } = await pendingP;

    const responderSync = waitForEvent<{ pendingHintRequest: null }>(
      clientB,
      SocketEvents.ROOM_SYNC,
    );
    clientB.emit(SocketEvents.HINT_DENY, { requestId });

    const syncPayload = await responderSync;
    expect(syncPayload.pendingHintRequest).toBeNull();
  });
});

describe("Hint handler - 30s consent timeout and disconnect", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
    mockFindHintsByProblemId.mockReset();
  });

  async function setup() {
    const store = pureStore();
    const room = await createRoomHandle(store, "collaboration");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.hintLimit = 2;
    });

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, { roomStore: store });

    const clientA = createTestClient(server.port, room.roomCode);
    clients.push(clientA);
    await waitForEvent(clientA, "connect");
    const joinPA = waitForEvent(clientA, SocketEvents.USER_JOINED);
    clientA.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await joinPA;

    const clientB = createTestClient(server.port, room.roomCode);
    clients.push(clientB);
    await waitForEvent(clientB, "connect");
    const joinPB = waitForEvent(clientB, SocketEvents.USER_JOINED);
    clientB.emit(SocketEvents.USER_JOIN, { displayName: "Bob" });
    await joinPB;

    return { room, clientA, clientB };
  }

  it("auto-denies after 30s timeout", async () => {
    const { room, clientA, clientB } = await setup();

    // Alice requests -> Bob receives HINT_PENDING
    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    await pendingP;

    expect((await room.read()).pendingHintRequest).not.toBeNull();

    // Register denied listener with timeout longer than HINT_CONSENT_MS,
    // since fake timers control both waitForEvent's timeout and the consent timer.
    const deniedP = waitForEvent(
      clientA,
      SocketEvents.HINT_DENIED,
      TIMEOUTS.HINT_CONSENT_MS + 5000,
    );

    // Advance past the 30s consent timeout
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);

    expect(await deniedP).toMatchObject({ reason: "expired" });

    expect((await room.read()).pendingHintRequest).toBeNull();
    expect((await room.read()).hintsUsed).toBe(0);
  });

  it("syncs the responder back to idle when the consent request times out", async () => {
    const { clientA, clientB } = await setup();

    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    await pendingP;

    const responderSync = waitForEvent<{ pendingHintRequest: null }>(
      clientB,
      SocketEvents.ROOM_SYNC,
      TIMEOUTS.HINT_CONSENT_MS + 5000,
    );

    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);

    const syncPayload = await responderSync;
    expect(syncPayload.pendingHintRequest).toBeNull();
  });

  it("clears pending state when requester disconnects", async () => {
    const { room, clientA, clientB } = await setup();

    // Alice requests -> Bob receives HINT_PENDING
    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    await pendingP;

    expect((await room.read()).pendingHintRequest).not.toBeNull();

    // Listen for USER_LEFT on Bob to confirm server processed Alice's disconnect
    const leftP = waitForEvent(clientB, SocketEvents.USER_LEFT, TIMEOUTS.HINT_CONSENT_MS + 5000);

    // Alice disconnects
    clientA.disconnect();

    // Wait for server to process disconnect (USER_LEFT emitted by roomHandler)
    await leftP;

    expect((await room.read()).pendingHintRequest).toBeNull();

    // Advance past 30s to verify no stale timeout fires (timer was cleared)
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);

    // No error thrown -- timer was cleared
  });

  it("syncs the responder back to idle when the requester disconnects", async () => {
    const { clientA, clientB } = await setup();

    const pendingP = waitForEvent<HintPendingPayload>(clientB, SocketEvents.HINT_PENDING);
    clientA.emit(SocketEvents.HINT_REQUEST);
    await pendingP;

    const responderSync = waitForEvent<{ pendingHintRequest: null }>(
      clientB,
      SocketEvents.ROOM_SYNC,
      TIMEOUTS.HINT_CONSENT_MS + 5000,
    );

    clientA.disconnect();

    const syncPayload = await responderSync;
    expect(syncPayload.pendingHintRequest).toBeNull();
  });
});

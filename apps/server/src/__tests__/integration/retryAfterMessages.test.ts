import type {
  EventRejectedPayload,
  ExecutionError,
  Hint,
  ImportStatusPayload,
  InterviewerMessage,
} from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { OperationLimitExceededError, type OperationLimiter } from "../../lib/operationLimiter.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { Room } from "../../models/Room.js";
import type { InterviewerSupervisor } from "../../services/interviewer/InterviewerSupervisor.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { type HintRoom, hintTestProblem, setupHintRoom } from "../helpers/hintTestHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";
import {
  createHeldJudge0,
  LEETCODE_URL,
  makeBoilerplate,
  makeProblem,
  makeProblemDetail,
  makeVisibleCase,
  NEW_PROBLEM_ID,
  OLD_PROBLEM_ID,
} from "../helpers/storeHandlerFixture.js";

const mockGetById = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({ problemService: { getById: mockGetById } }));

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn(async (id: string) => [makeVisibleCase(id)]),
    findByProblemId: vi.fn(async (id: string) => [makeVisibleCase(id)]),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn(async (id: string) => makeBoilerplate(id)),
  },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

const logger = createLogger("silent");

/** 948 s left in the window, which reads as 16 minutes (AC-L2a). */
const WAIT_SECONDS = 948;
const WAIT_TEXT = "Try again in 16 minutes.";
const SECONDS_COUNT = /\d+\s*s\b|second/;

/** Allows every bucket except `refused`, which reports WAIT_SECONDS left. */
function refusing(refused: string): RateLimitConsumer {
  return {
    consume: (bucket: string) =>
      bucket === refused
        ? { allowed: false, retryAfterSeconds: WAIT_SECONDS }
        : { allowed: true, retryAfterSeconds: 0 },
  };
}

/** An operation limiter that is always full. */
function fullLimiter(name: string): OperationLimiter {
  return {
    run: () => Promise.reject(new OperationLimitExceededError(name)),
    snapshot: () => ({ name, active: 1, queued: 0, maxInFlight: 1, maxQueue: 0 }),
  } as unknown as OperationLimiter;
}

interface Session {
  port: number;
  roomCode: string;
  connect(): Promise<ClientSocket>;
  join(displayName: string): Promise<ClientSocket>;
}

const cleanups: Array<() => Promise<void>> = [];

async function openRoom(
  deps: Omit<SocketIODeps, "roomStore" | "roomDocs">,
  arrange: (room: Room) => void = () => {},
): Promise<Session> {
  const store = wrapStoreForPurity(new MemoryRoomStore());
  const { roomCode } = await store.create("collaboration");
  await store.update(roomCode, (room) => {
    arrange(room);
    return true;
  });
  const doc = new Y.Doc();
  doc
    .getText("monaco")
    .insert(0, "class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]");
  const server = await createTestServer();
  const clients: ClientSocket[] = [];
  const resources = setupSocketIO(server.io, logger, {
    ...deps,
    roomStore: store,
    roomDocs: roomDocsFrom((code) => (code === roomCode ? doc : undefined)),
  });
  const interviewers: InterviewerSupervisor | undefined = resources.interviewers;
  cleanups.push(async () => {
    for (const client of clients) client.disconnect();
    await interviewers?.close();
    await store.destroy(roomCode);
    doc.destroy();
    await server.cleanup();
  });

  const connect = async () => {
    const client = createTestClient(server.port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  };
  return {
    port: server.port,
    roomCode,
    connect,
    join: async (displayName) => {
      const client = await connect();
      const joined = waitForEvent(client, SocketEvents.USER_JOINED);
      client.emit(SocketEvents.USER_JOIN, { displayName });
      await joined;
      return client;
    },
  };
}

beforeEach(async () => {
  await globalCounters.reset();
  mockGetById.mockReset();
  mockGetById.mockImplementation(async (id: string) => makeProblemDetail(id));
  mockFindProblem.mockReset();
  mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("server wait messages use whole minutes (AC-L2c, R-15)", () => {
  it("join attempts", async () => {
    const session = await openRoom({ ipRateLimiter: refusing("join-attempt") });
    const client = await session.connect();

    const rejected = waitForEvent<EventRejectedPayload>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    const payload = await rejected;

    expect(payload.event).toBe(SocketEvents.USER_JOIN);
    expect(payload.reason).toBe(`Too many join attempts. ${WAIT_TEXT}`);
    expect(payload.reason).not.toMatch(SECONDS_COUNT);
    // The payload keeps the exact wait for the client's own countdown text.
    expect(payload.retryAfterSeconds).toBe(WAIT_SECONDS);
  });

  it("websocket connections", async () => {
    const server = await createTestServer();
    cleanups.push(() => server.cleanup());
    setupSocketIO(server.io, logger, { ipRateLimiter: refusing("ws-connect") });
    const client = createTestClient(server.port, "abc-xyz", { reconnection: false });
    cleanups.push(async () => {
      client.disconnect();
    });

    const error = await waitForEvent<Error>(client, "connect_error");

    expect(error.message).toBe(`Too many websocket connections. ${WAIT_TEXT}`);
  });

  it("executions", async () => {
    const judge0 = createHeldJudge0();
    const session = await openRoom(
      { judge0Client: judge0, ipRateLimiter: refusing("judge0-exec") },
      (room) => {
        room.problemId = OLD_PROBLEM_ID;
      },
    );
    const alice = await session.join("Alice");

    const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
    alice.emit(SocketEvents.CODE_RUN);
    const payload = await error;

    expect(payload.errorType).toBe(ExecutionErrorType.IP_LIMIT);
    expect(payload.message).toBe(`Too many executions. ${WAIT_TEXT}`);
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("editor resets", async () => {
    const session = await openRoom({ ipRateLimiter: refusing("editor-reset") }, (room) => {
      room.problemId = OLD_PROBLEM_ID;
      room.isEditorResetPending = true;
    });
    const alice = await session.connect();
    const hydrated = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
    alice.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    await hydrated;

    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    alice.emit(SocketEvents.EDITOR_RESET);

    expect((await error).message).toBe(`Too many editor resets. ${WAIT_TEXT}`);
  });

  it("import attempts", async () => {
    const importProblem = vi.fn(async () => ({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL }));
    const session = await openRoom({
      enableProblemImport: true,
      importProblem,
      ipRateLimiter: refusing("problem-import"),
    });
    const alice = await session.join("Alice");

    const status = waitForEvent<ImportStatusPayload>(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
      accept: (payload) => payload.status === "failed",
    });
    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    const payload = await status;

    expect(payload.message).toBe(`Too many import attempts. ${WAIT_TEXT}`);
    expect(payload.retryAfterSeconds).toBe(WAIT_SECONDS);
    expect(importProblem).not.toHaveBeenCalled();
  });

  it("the busy import service", async () => {
    const importProblem = vi.fn(async () => ({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL }));
    const session = await openRoom({
      enableProblemImport: true,
      importProblem,
      operationLimiters: { imports: fullLimiter("imports") },
    });
    const alice = await session.join("Alice");

    const status = waitForEvent<ImportStatusPayload>(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
      accept: (payload) => payload.status === "failed",
    });
    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    const payload = await status;

    // The operation limiter reports 1 s, which reads as 1 minute.
    expect(payload.message).toBe("Import service is busy. Try again in 1 minute.");
    expect(payload.message).not.toMatch(SECONDS_COUNT);
  });

  describe("interviewer actions", () => {
    const interviewerDeps = (refused: string) => ({
      openaiComplete: vi
        .fn()
        .mockResolvedValue(
          JSON.stringify({ action: "ask", message: "Why a nested loop?", lineRef: null }),
        ),
      enableInterviewer: true,
      interviewerEvaluationIntervalMs: 60_000,
      ipRateLimiter: refusing(refused),
    });

    it("toggles", async () => {
      const session = await openRoom(interviewerDeps("interviewer-toggle"), (room) => {
        room.problemId = OLD_PROBLEM_ID;
      });
      const alice = await session.join("Alice");

      const error = waitForEvent<{ message: string }>(alice, SocketEvents.INTERVIEWER_ERROR);
      alice.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

      expect((await error).message).toBe(`Too many interviewer toggles. ${WAIT_TEXT}`);
    });

    it("messages", async () => {
      const session = await openRoom(interviewerDeps("interviewer-message"), (room) => {
        room.problemId = OLD_PROBLEM_ID;
      });
      const alice = await session.join("Alice");
      const intro = waitForEvent<InterviewerMessage>(alice, SocketEvents.INTERVIEWER_MESSAGE);
      alice.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
      await intro;

      const error = waitForEvent<{ message: string }>(alice, SocketEvents.INTERVIEWER_ERROR);
      alice.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Hello." });

      expect((await error).message).toBe(`Too many interviewer messages. ${WAIT_TEXT}`);
    });
  });

  describe("hints", () => {
    let hintRoom: HintRoom | undefined;

    afterEach(async () => {
      await hintRoom?.cleanup();
      hintRoom = undefined;
    });

    const llmDeps = {
      findStoredHint: vi.fn(async (): Promise<Hint | null> => null),
      groqClient: {
        streamCompletion: vi.fn(async function* () {
          yield "Unused";
        }),
      },
      enableLLMHintFallback: true,
    };

    it("hint requests", async () => {
      mockFindProblem.mockResolvedValue(hintTestProblem);
      hintRoom = await setupHintRoom({
        store: new MemoryRoomStore(),
        logger,
        userNames: ["Alice"],
        deps: { ...llmDeps, ipRateLimiter: refusing("llm-hint") },
      });
      const [alice] = hintRoom.clients;
      if (!alice) throw new Error("no client");

      const error = waitForEvent<{ message: string }>(alice, SocketEvents.HINT_ERROR);
      alice.emit(SocketEvents.HINT_REQUEST);

      expect((await error).message).toBe(`Too many hint requests. ${WAIT_TEXT}`);
    });

    it("the busy AI hint service", async () => {
      mockFindProblem.mockResolvedValue(hintTestProblem);
      hintRoom = await setupHintRoom({
        store: new MemoryRoomStore(),
        logger,
        userNames: ["Alice"],
        deps: { ...llmDeps, operationLimiters: { llm: fullLimiter("llm") } },
      });
      const [alice] = hintRoom.clients;
      if (!alice) throw new Error("no client");

      const error = waitForEvent<{ message: string }>(alice, SocketEvents.HINT_ERROR);
      alice.emit(SocketEvents.HINT_REQUEST);

      // The operation limiter reports 1 s, which reads as 1 minute.
      expect((await error).message).toBe("AI hint service is busy. Try again in 1 minute.");
    });
  });
});

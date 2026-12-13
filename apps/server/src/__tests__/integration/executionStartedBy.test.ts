import type {
  BoilerplateTemplate,
  ExecutionStartedPayload,
  Problem,
  RoomState,
  TestCase,
} from "@codeshare/shared";
import {
  executionStartedBySchema,
  executionStartedPayloadSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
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

const testCases: TestCase[] = [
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
    findVisible: vi.fn(() => Promise.resolve(testCases)),
    findByProblemId: vi.fn(() => Promise.resolve(testCases)),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn(() => Promise.resolve(mockBoilerplate)),
  },
  problemRepository: {
    findById: vi.fn(() => Promise.resolve(mockProblem)),
    findAll: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    // The late joiner's problem hydration has nothing to load.
    getById: vi.fn(() => Promise.resolve(null)),
  },
}));

const logger = createLogger("silent");

function nonceOf(harnessSource: string): string {
  const match =
    harnessSource.match(/===HARNESS_RESULT_([a-f0-9]+)===/) ??
    harnessSource.match(/_NONCE = "([a-f0-9]+)"/);
  return match?.[1] ?? "unknown";
}

function acceptedResponse(nonce: string) {
  const payload = JSON.stringify({
    results: [{ index: 0, status: "ok", elapsed_ms: 10, got_json: [0, 1], got_repr: "[0, 1]" }],
    userStdout: "",
  });
  return {
    stdout: `===HARNESS_RESULT_${nonce}===\n${payload}\n===END_HARNESS_RESULT_${nonce}===\n`,
    stderr: null,
    status: { id: 3, description: "Accepted" },
    time: "0.01",
    memory: 9000,
  };
}

/** Holds Judge0 until the test releases it, so the run stays in progress. */
function holdJudge0() {
  let release: (() => void) | undefined;
  let fail: ((err: Error) => void) | undefined;
  mockSubmit.mockImplementation((harnessSource: string) => {
    const nonce = nonceOf(harnessSource);
    return new Promise((resolve, reject) => {
      release = () => resolve(acceptedResponse(nonce));
      fail = reject;
    });
  });
  return {
    release: () => release?.(),
    fail: (err: Error) => fail?.(err),
  };
}

describe("who started a run", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockSubmit.mockReset();
  });

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup() {
    const store = wrapStoreForPurity(new MemoryRoomStore());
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
    });
    return { server, room };
  }

  async function connect(port: number, roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  /** Joins and returns the room state the join sent. */
  async function join(client: ClientSocket, displayName: string): Promise<RoomState> {
    const joined = waitForEvent(client, SocketEvents.USER_JOINED);
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await joined;
    return synced;
  }

  function startedByOf(state: RoomState): unknown {
    return (state as unknown as Record<string, unknown>).executionStartedBy;
  }

  it("sends every person the starter's name with the start of a run", async () => {
    const { server, room } = await setup();
    const judge0 = holdJudge0();
    const alex = await connect(server.port, room.roomCode);
    const blair = await connect(server.port, room.roomCode);
    await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    await join(blair, "Blair");
    await peerJoined;
    const started = [alex, blair].map((client) =>
      waitForEvent<ExecutionStartedPayload>(client, SocketEvents.EXECUTION_STARTED),
    );
    const result = waitForEvent(blair, SocketEvents.EXECUTION_RESULT);

    alex.emit(SocketEvents.CODE_RUN);
    const payloads = await Promise.all(started);
    judge0.release();
    await result;

    for (const payload of payloads) {
      expect(executionStartedPayloadSchema.parse(payload)).toMatchObject({
        executionType: "run",
        startedBy: "Alex",
      });
    }
  });

  it("sends the starter's name with the start of a submit", async () => {
    const { server, room } = await setup();
    const judge0 = holdJudge0();
    const blair = await connect(server.port, room.roomCode);
    await join(blair, "Blair");
    const started = waitForEvent<ExecutionStartedPayload>(blair, SocketEvents.EXECUTION_STARTED);
    const result = waitForEvent(blair, SocketEvents.EXECUTION_RESULT);

    blair.emit(SocketEvents.CODE_SUBMIT);
    const payload = await started;
    judge0.release();
    await result;

    expect(executionStartedPayloadSchema.parse(payload)).toMatchObject({
      executionType: "submit",
      startedBy: "Blair",
    });
  });

  it("has no starter in room state before any run", async () => {
    const { server, room } = await setup();
    const alex = await connect(server.port, room.roomCode);

    const state = await join(alex, "Alex");

    expect(state).toHaveProperty("executionStartedBy", null);
  });

  it.each([
    ["run", SocketEvents.CODE_RUN],
    ["submit", SocketEvents.CODE_SUBMIT],
  ] as const)("shows a person who joins during a %s who started it and which action", async (executionType, event) => {
    const { server, room } = await setup();
    const judge0 = holdJudge0();
    const alex = await connect(server.port, room.roomCode);
    await join(alex, "Alex");
    const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
    alex.emit(event);
    await started;

    const blair = await connect(server.port, room.roomCode);
    const state = await join(blair, "Blair");
    const result = waitForEvent(alex, SocketEvents.EXECUTION_RESULT);
    judge0.release();
    await result;

    expect(state.executionInProgress).toBe(true);
    expect(executionStartedBySchema.parse(startedByOf(state))).toMatchObject({
      displayName: "Alex",
      executionType,
    });
  });

  it("clears the starter from room state when the run finishes", async () => {
    const { server, room } = await setup();
    const judge0 = holdJudge0();
    const alex = await connect(server.port, room.roomCode);
    await join(alex, "Alex");
    const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
    const result = waitForEvent(alex, SocketEvents.EXECUTION_RESULT);
    alex.emit(SocketEvents.CODE_RUN);
    await started;
    judge0.release();
    await result;

    const blair = await connect(server.port, room.roomCode);
    const state = await join(blair, "Blair");

    expect(state.executionInProgress).toBe(false);
    expect(state).toHaveProperty("executionStartedBy", null);
  });

  it("clears the starter from room state when the run fails", async () => {
    const { server, room } = await setup();
    const judge0 = holdJudge0();
    const alex = await connect(server.port, room.roomCode);
    await join(alex, "Alex");
    const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
    const error = waitForEvent(alex, SocketEvents.EXECUTION_ERROR);
    alex.emit(SocketEvents.CODE_RUN);
    await started;
    judge0.fail(new Error("Judge0 API error: 500"));
    await error;

    const blair = await connect(server.port, room.roomCode);
    const state = await join(blair, "Blair");

    expect(state.executionInProgress).toBe(false);
    expect(state).toHaveProperty("executionStartedBy", null);
  });
});

import type { ProblemDetail, RoomMode, RunResult } from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import {
  RoomSchemaTooNewError,
  RoomStateInvalidError,
  RoomStoreUnavailableError,
  RoomUpdateConflictError,
} from "../../models/roomStoreErrors.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  collect,
  createDeferred,
  createGatedIpLimiter,
  createHeldJudge0,
  createStoreFixture,
  LEETCODE_URL,
  makeBoilerplate,
  makeProblem,
  makeProblemDetail,
  makeVisibleCase,
  NEW_PROBLEM_ID,
  OLD_PROBLEM_ID,
  type StoreFixture,
} from "../helpers/storeHandlerFixture.js";

const mockGetById = vi.hoisted(() => vi.fn());
const mockFindBoilerplate = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());
const mockFindVisible = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({ problemService: { getById: mockGetById } }));

vi.mock("@codeshare/db", () => ({
  testCaseRepository: { findVisible: mockFindVisible, findByProblemId: mockFindVisible },
  boilerplateRepository: { findByProblemAndLanguage: mockFindBoilerplate },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

// Calls are counted from when the failures are armed, after the join.
interface StoreFailures {
  // 1-based numbers of the read calls that reject. Read 1 is the auth middleware's.
  getCalls?: number[];
  // 1-based numbers of the update calls that reject.
  updateCalls?: number[];
}

// Each error a shared store can reject with.
const STORE_ERRORS: Array<{ name: string; make: () => Error }> = [
  { name: "RoomStoreUnavailableError", make: () => new RoomStoreUnavailableError("EVALSHA") },
  { name: "RoomUpdateConflictError", make: () => new RoomUpdateConflictError(5) },
  { name: "RoomStateInvalidError", make: () => new RoomStateInvalidError(["users"]) },
  { name: "RoomSchemaTooNewError", make: () => new RoomSchemaTooNewError(1) },
];

/** Store whose chosen reads or updates reject once armed, like a shared store during an outage. */
function failingStore(inner: RoomStore, makeError: () => Error = () => new Error("store down")) {
  let failures: StoreFailures = {};
  let gets = 0;
  let updates = 0;
  const store: RoomStore = {
    create: (mode) => inner.create(mode),
    async get(code) {
      gets += 1;
      if (failures.getCalls?.includes(gets)) throw makeError();
      return inner.get(code);
    },
    async update<T>(code: string, mutate: (room: Room) => T) {
      updates += 1;
      if (failures.updateCalls?.includes(updates)) throw makeError();
      return inner.update(code, mutate);
    },
    destroyIf: (code, shouldDestroy) => inner.destroyIf(code, shouldDestroy),
    destroy: (code) => inner.destroy(code),
    count: () => inner.count(),
  };
  const arm = (next: StoreFailures) => {
    failures = next;
    gets = 0;
    updates = 0;
  };
  return { store, arm };
}

interface FailureCase {
  name: string;
  send: [string, unknown?];
  reply: string;
  expected: Record<string, unknown>;
}

const RUN_UNAVAILABLE = {
  errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
  message: "The code runner isn't available right now. Your code is safe. Try again in a minute.",
};

const REQUESTS: FailureCase[] = [
  {
    name: "run",
    send: [SocketEvents.CODE_RUN],
    reply: SocketEvents.EXECUTION_ERROR,
    expected: RUN_UNAVAILABLE,
  },
  {
    name: "problem select",
    send: [SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID }],
    reply: SocketEvents.PROBLEM_ERROR,
    expected: { message: "Failed to load problem. Please try again." },
  },
  {
    name: "problem import",
    send: [SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL }],
    reply: SocketEvents.PROBLEM_IMPORT_STATUS,
    expected: {
      status: "failed",
      message: "Problem import is unavailable right now. Try again shortly.",
    },
  },
  {
    name: "custom test case add",
    send: [SocketEvents.TESTCASE_ADD, { input: { nums: [1], target: 1 }, expectedOutput: [0] }],
    reply: SocketEvents.TESTCASE_ERROR,
    expected: { message: "Failed to add test case. Please try again." },
  },
];

describe("handlers when the room store fails", () => {
  let fixture: StoreFixture | undefined;
  const importProblem = vi.fn();

  beforeEach(async () => {
    await globalCounters.reset();
    for (const mock of [mockGetById, mockFindBoilerplate, mockFindProblem, mockFindVisible]) {
      mock.mockReset();
    }
    importProblem.mockReset();
    importProblem.mockResolvedValue({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL });
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  async function setup(options: {
    failures: StoreFailures;
    mode?: RoomMode;
    deps?: Parameters<typeof createStoreFixture>[0]["deps"];
    makeError?: () => Error;
  }) {
    const inner = new MemoryRoomStore();
    const failing = failingStore(inner, options.makeError);
    fixture = await createStoreFixture({
      store: failing.store,
      createWith: inner,
      mode: options.mode,
      deps: { enableProblemImport: true, importProblem, ...options.deps },
    });
    const client = await fixture.join(options.mode === "interview" ? "Interviewer" : "Alice");
    await fixture.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    // The join reads and writes through the store too, so fail only the calls after it.
    failing.arm(options.failures);
    return { f: fixture, client };
  }

  it.each(REQUESTS)("answers a $name with an error when the store read fails", async (request) => {
    const { client: alice } = await setup({
      failures: { getCalls: [2] },
      deps: { judge0Client: createHeldJudge0() },
    });

    const reply = waitForEvent(alice, request.reply);
    alice.emit(...request.send);

    expect(await reply).toEqual(request.expected);
  });

  describe.each(STORE_ERRORS)("when the store rejects with $name", ({ make }) => {
    it.each(REQUESTS)("answers a $name read with an error", async (request) => {
      const { client: alice } = await setup({
        failures: { getCalls: [2] },
        deps: { judge0Client: createHeldJudge0() },
        makeError: make,
      });

      const reply = waitForEvent(alice, request.reply);
      alice.emit(...request.send);

      expect(await reply).toEqual(request.expected);
    });

    it.each(
      REQUESTS.filter((request) => request.name !== "problem import"),
    )("answers a $name write with an error", async (request) => {
      const { client: alice } = await setup({
        failures: { updateCalls: [1] },
        deps: { judge0Client: createHeldJudge0() },
        makeError: make,
      });

      const reply = waitForEvent(alice, request.reply);
      alice.emit(...request.send);

      expect(await reply).toEqual(request.expected);
    });
  });

  it.each(
    REQUESTS.filter((request) => request.name !== "problem import"),
  )("answers a $name with an error when the store write fails", async (request) => {
    const judge0 = createHeldJudge0();
    const { client: alice } = await setup({
      failures: { updateCalls: [1] },
      deps: { judge0Client: judge0 },
    });
    const started = collect(alice, SocketEvents.EXECUTION_STARTED);

    const reply = waitForEvent(alice, request.reply);
    alice.emit(...request.send);

    expect(await reply).toEqual(request.expected);
    expect(started).toEqual([]);
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("answers an import with no scrape or quota when the room slot write fails", async () => {
    const { f, client: alice } = await setup({ failures: { updateCalls: [1] } });
    const failed = waitForEvent(alice, SocketEvents.PROBLEM_IMPORT_STATUS);

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });

    expect(await failed).toEqual({
      status: "failed",
      message: "Problem import is unavailable right now. Try again shortly.",
    });
    expect(importProblem).not.toHaveBeenCalled();
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(0);
    expect((await f.room()).importsUsed).toBe(0);
  });

  it("fails an import for the room and keeps its quota when the switch write fails", async () => {
    const { f, client: alice } = await setup({ failures: { updateCalls: [2] } });
    const statuses = collect<{ status: string; message?: string }>(
      alice,
      SocketEvents.PROBLEM_IMPORT_STATUS,
    );

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });

    await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe("failed"));
    expect(statuses.at(-1)?.message).toBe("Failed to load the imported problem. Please try again.");
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
    expect((await f.room()).problemId).toBe(OLD_PROBLEM_ID);
  });

  it("sends a failed claim renewal to the whole room so nobody stays locked", async () => {
    const judge0 = createHeldJudge0();
    const { f, client: alice } = await setup({
      // Update 1 is Bob's join, 2 the claim and 3 the renewal.
      failures: { updateCalls: [3] },
      deps: { judge0Client: judge0 },
    });
    const bob = await f.join("Bob");
    const errors = [alice, bob].map((client) => waitForEvent(client, SocketEvents.EXECUTION_ERROR));

    alice.emit(SocketEvents.CODE_RUN);

    const received = await Promise.all(errors);
    // Sent after the finish commits.
    const unavailable = { ...RUN_UNAVAILABLE, stateVersion: (await f.room()).version };
    expect(received).toEqual([unavailable, unavailable]);
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("still sends the run result when the store rejects the finish", async () => {
    const judge0 = createHeldJudge0();
    const { f, client: alice } = await setup({
      failures: { updateCalls: [3] },
      deps: { judge0Client: judge0 },
    });

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();

    expect((await result).type).toBe("run");
    // The claim stays until it goes stale.
    expect((await f.room()).executionClaim).not.toBeNull();
  });

  describe("when a claim lost at renewal can't be finished", () => {
    async function loseClaimAtRenewal(takeClaim: (room: Room) => void) {
      const judge0 = createHeldJudge0();
      const { f, client: alice } = await setup({
        // Update 1 is Bob's join, 2 the claim, 3 the renewal and 4 the finish.
        failures: { updateCalls: [4] },
        deps: { judge0Client: judge0 },
      });
      const bob = await f.join("Bob");
      const boilerplate = createDeferred<ReturnType<typeof makeBoilerplate>>();
      mockFindBoilerplate.mockReturnValueOnce(boilerplate.promise);
      const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
      alice.emit(SocketEvents.CODE_RUN);
      await started;
      await f.setRoom(takeClaim);
      const release = () => boilerplate.resolve(makeBoilerplate(OLD_PROBLEM_ID));
      return { alice, bob, judge0, release };
    }

    it("sends a switch to the whole room so nobody stays locked", async () => {
      const { alice, bob, judge0, release } = await loseClaimAtRenewal((room) =>
        room.switchProblem(NEW_PROBLEM_ID, 1),
      );
      const errors = [alice, bob].map((client) =>
        waitForEvent(client, SocketEvents.EXECUTION_ERROR),
      );
      release();

      const problemChanged = {
        errorType: ExecutionErrorType.API_ERROR,
        message: "The problem changed during the run. Run it again.",
      };
      expect(await Promise.all(errors)).toEqual([problemChanged, problemChanged]);
      expect(judge0.submit).not.toHaveBeenCalled();
    });

    it("sends it to the requester only while a newer run is active", async () => {
      const { alice, bob, release } = await loseClaimAtRenewal((room) => room.startExecution());
      const bobErrors = collect(bob, SocketEvents.EXECUTION_ERROR);
      const error = waitForEvent(alice, SocketEvents.EXECUTION_ERROR);
      release();

      expect(await error).toEqual({
        errorType: ExecutionErrorType.API_ERROR,
        message: "Execution was cancelled because another run started.",
        isRunStillActive: true,
      });
      const rejected = waitForEvent<{ reason: string }>(bob, SocketEvents.EVENT_REJECTED);
      bob.emit(SocketEvents.CODE_RUN);
      expect((await rejected).reason).toBe("Execution already in progress.");
      expect(bobErrors).toEqual([]);
    });
  });

  it("answers a solution reveal with an error when the store read fails", async () => {
    const { client: interviewer } = await setup({ failures: { getCalls: [2] }, mode: "interview" });

    const reply = waitForEvent(interviewer, SocketEvents.EVENT_REJECTED);
    interviewer.emit(SocketEvents.SOLUTION_REVEAL);

    // AC-XD7: a refused reveal answers with event:rejected and the same text.
    expect(await reply).toEqual({
      event: SocketEvents.SOLUTION_REVEAL,
      reason: "Failed to reveal solution. Please try again.",
    });
  });
});

describe("handlers when the room is destroyed during a request", () => {
  let fixture: StoreFixture | undefined;

  beforeEach(async () => {
    await globalCounters.reset();
    mockGetById.mockReset();
    mockFindBoilerplate.mockReset();
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  async function setup(deps: Parameters<typeof createStoreFixture>[0]["deps"] = {}) {
    const f = await createStoreFixture({ store: new MemoryRoomStore(), deps });
    fixture = f;
    const alice = await f.join("Alice");
    await f.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    return { f, alice };
  }

  it("answers a run with an error when the room goes before the claim", async () => {
    const ip = createGatedIpLimiter("judge0-exec");
    const judge0 = createHeldJudge0();
    const { f, alice } = await setup({ judge0Client: judge0, ipRateLimiter: ip.limiter });

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(ip.gatedCalls()).toBe(1));
    const error = waitForEvent(alice, SocketEvents.EXECUTION_ERROR);
    await f.destroyRoom();
    ip.open();

    expect(await error).toEqual({
      errorType: ExecutionErrorType.API_ERROR,
      message: "Room not found.",
    });
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("answers a select with an error when the room goes during the lookup", async () => {
    const lookup = createDeferred<ProblemDetail>();
    mockGetById.mockReturnValue(lookup.promise);
    const { f, alice } = await setup();

    alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID });
    await vi.waitFor(() => expect(mockGetById).toHaveBeenCalled());
    const error = waitForEvent(alice, SocketEvents.PROBLEM_ERROR);
    await f.destroyRoom();
    lookup.resolve(makeProblemDetail(NEW_PROBLEM_ID));

    expect(await error).toEqual({ message: "Room not found." });
  });

  it("keeps an import's daily quota when the room goes during the scrape", async () => {
    const imported = createDeferred<{ id: string; sourceUrl: string | null }>();
    const importProblem = vi.fn(() => imported.promise);
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const { f, alice } = await setup({ enableProblemImport: true, importProblem });

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(importProblem).toHaveBeenCalled());
    const failed = waitForEvent<{ status: string }>(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
      accept: (payload) => payload.status === "failed",
    });
    await f.destroyRoom();
    imported.resolve({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL });

    expect(await failed).toEqual({ status: "failed", message: "Room not found." });
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
  });

  it("rejects an import with no scrape or quota when the room goes before the scrape", async () => {
    const ip = createGatedIpLimiter("problem-import");
    const importProblem = vi.fn();
    const { f, alice } = await setup({
      enableProblemImport: true,
      importProblem,
      ipRateLimiter: ip.limiter,
    });

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(ip.gatedCalls()).toBe(1));
    const failed = waitForEvent<{ status: string }>(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
      accept: (payload) => payload.status === "failed",
    });
    await f.destroyRoom();
    ip.open();

    expect(await failed).toEqual({ status: "failed", message: "Room not found." });
    expect(importProblem).not.toHaveBeenCalled();
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(0);
  });

  it("answers a custom test case add with an error when the room goes during the lookup", async () => {
    const lookup = createDeferred<void>();
    mockFindBoilerplate.mockImplementation(async (id: string) => {
      await lookup.promise;
      return makeBoilerplate(id);
    });
    const { f, alice } = await setup();

    alice.emit(SocketEvents.TESTCASE_ADD, { input: { nums: [1], target: 1 }, expectedOutput: [0] });
    await vi.waitFor(() => expect(mockFindBoilerplate).toHaveBeenCalled());
    const error = waitForEvent(alice, SocketEvents.TESTCASE_ERROR);
    await f.destroyRoom();
    lookup.resolve();

    expect(await error).toEqual({ message: "Room not found." });
  });
});

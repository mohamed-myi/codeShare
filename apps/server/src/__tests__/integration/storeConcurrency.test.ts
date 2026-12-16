import type {
  CustomTestCase,
  ExecutionError,
  ProblemDetail,
  ProblemLoadedPayload,
  RunResult,
} from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperationLimiter } from "../../lib/operationLimiter.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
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
  stateWithoutVersion,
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

const STORES: Array<[string, () => RoomStore]> = [
  ["memory store", () => new MemoryRoomStore()],
  ["purity-wrapped memory store", () => wrapStoreForPurity(new MemoryRoomStore())],
];

const RUNNING_MESSAGE = "Cannot switch problems while code is running.";
const HINT_MESSAGE = "Cannot switch problems while a hint is being delivered.";
const NEW_CASE: CustomTestCase = { input: { nums: [1, 2], target: 3 }, expectedOutput: [0, 1] };

describe.each(STORES)("handlers on the room store: %s", (_name, makeStore) => {
  let fixture: StoreFixture | undefined;

  beforeEach(async () => {
    await globalCounters.reset();
    mockGetById.mockReset();
    mockFindBoilerplate.mockReset();
    mockFindProblem.mockReset();
    mockFindVisible.mockReset();
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  // Joins first: a join with a problem set starts its own problem lookup.
  async function setup(
    names: string[],
    deps: Parameters<typeof createStoreFixture>[0]["deps"] = {},
  ) {
    const f = await createStoreFixture({ store: makeStore(), deps });
    fixture = f;
    const clients = [];
    for (const name of names) clients.push(await f.join(name));
    await f.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    return { f, clients };
  }

  it("starts exactly 1 of 2 concurrent runs and sends the other its error", async () => {
    const judge0 = createHeldJudge0();
    const ip = createGatedIpLimiter("judge0-exec");
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"], { judge0Client: judge0, ipRateLimiter: ip.limiter });
    const started = collect(alice, SocketEvents.EXECUTION_STARTED);
    const errors = [alice, bob].map((client) =>
      collect<ExecutionError>(client, SocketEvents.EXECUTION_ERROR),
    );

    alice.emit(SocketEvents.CODE_RUN);
    bob.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(ip.gatedCalls()).toBe(2));
    ip.open();

    await vi.waitFor(() => expect(errors.flat()).toHaveLength(1));
    // The refusal goes to the later press and names the person whose run started.
    const winner = errors[0].length === 1 ? "Bob" : "Alice";
    expect(errors.flat()[0]).toEqual({
      errorType: ExecutionErrorType.ROOM_LIMIT,
      message: `${winner} is already running the code.`,
      isRunStillActive: true,
    });
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalledTimes(1));
    const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();
    await result;

    expect(started).toHaveLength(1);
    expect((await f.room()).submissionsUsed).toBe(1);
    expect((await f.room()).executionClaim).toBeNull();
  });

  it("rejects a problem switch during a run and commits the run to the old problem", async () => {
    const judge0 = createHeldJudge0();
    const lookup = createDeferred<ProblemDetail>();
    mockGetById.mockReturnValue(lookup.promise);
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"], { judge0Client: judge0 });

    alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID });
    await vi.waitFor(() => expect(mockGetById).toHaveBeenCalled());
    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    lookup.resolve(makeProblemDetail(NEW_PROBLEM_ID));
    expect((await error).message).toBe(RUNNING_MESSAGE);

    const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();
    expect((await result).type).toBe("run");
    expect((await f.room()).problemId).toBe(OLD_PROBLEM_ID);
    expect((await f.room()).executionInProgress).toBe(false);
    expect((await f.room()).executionClaim).toBeNull();
    expect((await f.room()).submissionsUsed).toBe(1);
  });

  it("writes nothing and sends the room an error when a stale run finishes after a switch", async () => {
    const judge0 = createHeldJudge0();
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"], { judge0Client: judge0 });

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    await f.setRoom((room) => {
      room.executionStartedAt = new Date(Date.now() - room.executionStaleMs - 1_000);
    });
    const loaded = waitForEvent<ProblemLoadedPayload>(alice, SocketEvents.PROBLEM_LOADED);
    alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID });
    expect((await loaded).problem.id).toBe(NEW_PROBLEM_ID);
    const afterSwitch = stateWithoutVersion(await f.room());
    const results = [alice, bob].map((client) => collect(client, SocketEvents.EXECUTION_RESULT));
    const errors = [alice, bob].map((client) => waitForEvent(client, SocketEvents.EXECUTION_ERROR));

    judge0.releaseAll();

    const received = await Promise.all(errors);
    const stale = {
      errorType: ExecutionErrorType.API_ERROR,
      message: "The problem changed during the run. Run it again.",
      stateVersion: (await f.room()).version,
    };
    expect(received).toEqual([stale, stale]);
    expect(results.flat()).toEqual([]);
    expect(afterSwitch.problemId).toBe(NEW_PROBLEM_ID);
    expect(afterSwitch.executionClaim).toBeNull();
    expect(stateWithoutVersion(await f.room())).toEqual(afterSwitch);
  });

  it("answers only the requester when a stale run finishes during a newer run", async () => {
    const judge0 = createHeldJudge0();
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"], { judge0Client: judge0 });

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalledTimes(1));
    await f.setRoom((room) => {
      room.executionStartedAt = new Date(Date.now() - room.executionStaleMs - 1_000);
    });
    bob.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalledTimes(2));
    const results = [alice, bob].map((client) => collect(client, SocketEvents.EXECUTION_RESULT));
    const bobErrors = collect(bob, SocketEvents.EXECUTION_ERROR);
    const aliceError = waitForEvent(alice, SocketEvents.EXECUTION_ERROR);

    judge0.releaseFirst();

    expect(await aliceError).toEqual({
      errorType: ExecutionErrorType.API_ERROR,
      message: "Execution was cancelled because another run started.",
      isRunStillActive: true,
      stateVersion: expect.any(Number),
    });
    expect((await f.room()).isExecutionActive()).toBe(true);
    judge0.releaseAll();
    await vi.waitFor(() => expect(results.map((list) => list.length)).toEqual([1, 1]));
    expect(bobErrors).toEqual([]);
  });

  it("adds exactly 1 of 2 concurrent custom test cases at the cap minus 1", async () => {
    const lookup = createDeferred<void>();
    mockFindBoilerplate.mockImplementation(async (id: string) => {
      await lookup.promise;
      return makeBoilerplate(id);
    });
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"]);
    await f.setRoom((room) => {
      room.customTestCaseLimit = 2;
      room.customTestCases = [structuredClone(NEW_CASE)];
    });
    const added = collect(alice, SocketEvents.TESTCASE_ADDED);
    const errors = [alice, bob].map((client) =>
      collect<{ message: string }>(client, SocketEvents.TESTCASE_ERROR),
    );

    alice.emit(SocketEvents.TESTCASE_ADD, NEW_CASE);
    bob.emit(SocketEvents.TESTCASE_ADD, NEW_CASE);
    await vi.waitFor(() => expect(mockFindBoilerplate).toHaveBeenCalledTimes(2));
    lookup.resolve();

    await vi.waitFor(() => {
      expect(added).toHaveLength(1);
      expect(errors.flat()).toEqual([{ message: "Custom test case limit reached (2)." }]);
    });
    expect((await f.room()).customTestCases).toHaveLength(2);
  });

  it("rejects a custom test case when the problem switches during its lookup", async () => {
    const lookup = createDeferred<void>();
    mockFindBoilerplate.mockImplementation(async (id: string) => {
      await lookup.promise;
      return makeBoilerplate(id);
    });
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"]);
    const error = waitForEvent<{ message: string }>(alice, SocketEvents.TESTCASE_ERROR);

    alice.emit(SocketEvents.TESTCASE_ADD, NEW_CASE);
    await vi.waitFor(() => expect(mockFindBoilerplate).toHaveBeenCalled());
    const loaded = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
    alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID });
    await loaded;
    lookup.resolve();

    expect((await error).message).toBe("The problem changed. Add the test case again.");
    expect((await f.room()).problemId).toBe(NEW_PROBLEM_ID);
    expect((await f.room()).customTestCases).toEqual([]);
  });

  it("starts exactly 1 scrape for 2 concurrent imports at the room limit minus 1", async () => {
    const imported = createDeferred<{ id: string; sourceUrl: string | null }>();
    const importProblem = vi.fn(() => imported.promise);
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"], { enableProblemImport: true, importProblem });
    await f.setRoom((room) => {
      room.importLimit = 2;
      room.importsUsed = 1;
    });
    const statuses = [alice, bob].map((client) =>
      collect<{ status: string; message?: string }>(client, SocketEvents.PROBLEM_IMPORT_STATUS),
    );
    const withStatus = (status: string) =>
      statuses.flat().filter((payload) => payload.status === status);

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    bob.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(withStatus("failed")).toHaveLength(1));
    expect(withStatus("failed")[0]?.message).toBe("Session import limit reached (2/2).");
    imported.resolve({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL });

    await vi.waitFor(() => expect(withStatus("saved")).toHaveLength(2));
    expect(importProblem).toHaveBeenCalledTimes(1);
    expect((await f.room()).importsUsed).toBe(2);
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
  });

  it("gives back the room import slot when the import limiter rejects before the scrape", async () => {
    const imported = createDeferred<{ id: string; sourceUrl: string | null }>();
    const importProblem = vi.fn(() => imported.promise);
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const imports = new OperationLimiter({ name: "imports", maxInFlight: 1, maxQueue: 0 });
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"], {
      enableProblemImport: true,
      importProblem,
      operationLimiters: { imports },
    });
    const saved = waitForEvent(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
      accept: (payload: { status: string }) => payload.status === "saved",
    });
    const busy = waitForEvent<{ status: string; message?: string }>(
      bob,
      SocketEvents.PROBLEM_IMPORT_STATUS,
      { accept: (payload) => payload.status === "failed" },
    );

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(importProblem).toHaveBeenCalledTimes(1));
    bob.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });

    expect((await busy).message).toBe("Import service is busy. Try again in 1 minute.");
    expect((await f.room()).importsUsed).toBe(1);
    imported.resolve({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL });
    await saved;
    expect(importProblem).toHaveBeenCalledTimes(1);
    expect((await f.room()).importsUsed).toBe(1);
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
  });

  it("ends 2 concurrent selects on 1 problem and tells both clients that problem", async () => {
    const lookups = new Map<string, ReturnType<typeof createDeferred<ProblemDetail>>>();
    mockGetById.mockImplementation((id: string) => {
      const lookup = createDeferred<ProblemDetail>();
      lookups.set(id, lookup);
      return lookup.promise;
    });
    const {
      f,
      clients: [alice, bob],
    } = await setup(["Alice", "Bob"]);
    const loads = [alice, bob].map((client) =>
      collect<ProblemLoadedPayload>(client, SocketEvents.PROBLEM_LOADED),
    );

    alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: OLD_PROBLEM_ID });
    bob.emit(SocketEvents.PROBLEM_SELECT, { problemId: NEW_PROBLEM_ID });
    await vi.waitFor(() => expect(lookups.size).toBe(2));
    lookups.get(NEW_PROBLEM_ID)?.resolve(makeProblemDetail(NEW_PROBLEM_ID));
    lookups.get(OLD_PROBLEM_ID)?.resolve(makeProblemDetail(OLD_PROBLEM_ID));

    await vi.waitFor(() => expect(loads.map((list) => list.length)).toEqual([2, 2]));
    const finalId = (await f.room()).problemId;
    for (const list of loads) {
      expect(list.at(-1)?.problem.id).toBe(finalId);
    }
    expect(f.doc.getText("monaco").toString()).toBe(makeBoilerplate(finalId ?? "").template);
  });

  it.each([
    ["a run", RUNNING_MESSAGE],
    ["a hint stream", HINT_MESSAGE],
  ])("rejects an import before any scrape when %s starts first", async (_lock, message) => {
    const judge0 = createHeldJudge0();
    const ip = createGatedIpLimiter("problem-import");
    const importProblem = vi.fn();
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"], {
      judge0Client: judge0,
      ipRateLimiter: ip.limiter,
      enableProblemImport: true,
      importProblem,
    });
    const failed = waitForEvent<{ status: string; message?: string }>(
      alice,
      SocketEvents.PROBLEM_IMPORT_STATUS,
      { accept: (payload) => payload.status === "failed" },
    );

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(ip.gatedCalls()).toBe(1));
    if (message === RUNNING_MESSAGE) {
      alice.emit(SocketEvents.CODE_RUN);
      await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    } else {
      await f.setRoom((room) => {
        room.hintLimit = 2;
        room.startHintStream({
          problemId: OLD_PROBLEM_ID,
          hintIndex: room.hintsUsed,
          llmCallLimit: 15,
          claim: "hint-claim",
        });
      });
    }
    ip.open();

    expect((await failed).message).toBe(message);
    expect(importProblem).not.toHaveBeenCalled();
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(0);
    expect((await f.room()).importsUsed).toBe(0);
    expect((await f.room()).problemId).toBe(OLD_PROBLEM_ID);
    judge0.releaseAll();
  });

  it("keeps the daily quota and room slot when the switch is rejected after the scrape", async () => {
    const judge0 = createHeldJudge0();
    const imported = createDeferred<{ id: string; sourceUrl: string | null }>();
    const importProblem = vi.fn(() => imported.promise);
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"], { judge0Client: judge0, enableProblemImport: true, importProblem });
    const statuses = collect<{ status: string; message?: string }>(
      alice,
      SocketEvents.PROBLEM_IMPORT_STATUS,
    );

    alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
    await vi.waitFor(() => expect(importProblem).toHaveBeenCalled());
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    imported.resolve({ id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL });

    await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe("failed"));
    expect(statuses.at(-1)?.message).toBe(RUNNING_MESSAGE);
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(1);
    expect((await f.room()).importsUsed).toBe(1);
    expect((await f.room()).problemId).toBe(OLD_PROBLEM_ID);
    judge0.releaseAll();
    await waitForEvent(alice, SocketEvents.EXECUTION_RESULT);
  });

  it("can't scrape past the daily limit with imports rejected at the switch", async () => {
    mockGetById.mockResolvedValue(makeProblemDetail(NEW_PROBLEM_ID));
    const startRun = createDeferred<StoreFixture>();
    // A run starts during each scrape, so each switch is rejected.
    const importProblem = vi.fn(async () => {
      await (await startRun.promise).setRoom((room) => {
        room.startExecution();
      });
      return { id: NEW_PROBLEM_ID, sourceUrl: LEETCODE_URL };
    });
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"], { enableProblemImport: true, importProblem, importsDailyLimit: 2 });
    startRun.resolve(f);
    await f.setRoom((room) => {
      room.importLimit = 10;
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = waitForEvent<{ status: string }>(alice, SocketEvents.PROBLEM_IMPORT_STATUS, {
        accept: (payload) => payload.status === "failed",
      });
      alice.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: LEETCODE_URL });
      await failed;
      await f.setRoom((room) => {
        room.finishExecution(room.executionClaim ?? "");
      });
    }

    expect(importProblem).toHaveBeenCalledTimes(2);
    expect((await globalCounters.getStore().getUsageSnapshot()).imports).toBe(2);
    expect((await f.room()).importsUsed).toBe(2);
    expect((await f.room()).problemId).toBe(OLD_PROBLEM_ID);
  });

  it("sends the run result when the room is destroyed mid-run", async () => {
    const judge0 = createHeldJudge0();
    const {
      f,
      clients: [alice],
    } = await setup(["Alice"], { judge0Client: judge0 });

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    const result = waitForEvent<RunResult>(alice, SocketEvents.EXECUTION_RESULT);
    await f.destroyRoom();
    judge0.releaseAll();

    expect((await result).type).toBe("run");
  });
});

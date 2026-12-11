import type {
  BoilerplateTemplate,
  ExecutionError,
  ExecutionRenewedPayload,
  ExecutionStartedPayload,
  RoomState,
} from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  collect,
  createDeferred,
  createStoreFixture,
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

const PROBLEM_CHANGED: ExecutionError = {
  errorType: ExecutionErrorType.API_ERROR,
  message: "The problem changed during the run. Run it again.",
};
const CLAIM_LOST: ExecutionError = {
  errorType: ExecutionErrorType.API_ERROR,
  message: "Execution was cancelled because another run started.",
};
const CLAIM_EXPIRED: ExecutionError = {
  errorType: ExecutionErrorType.API_ERROR,
  message: "The run expired or the problem was selected again. Run it again.",
};

const COMPILE_ERROR = {
  stdout: null,
  stderr: "SyntaxError: invalid syntax in the old code",
  status: { id: 6, description: "Compilation Error" },
  time: null,
  memory: null,
};

/** Judge0 stub that answers every call with `response` once `release` is called. */
function heldJudge0(response: typeof COMPILE_ERROR) {
  const gate = createDeferred<void>();
  const submit = vi.fn(async () => {
    await gate.promise;
    return response;
  });
  return { submit, release: () => gate.resolve() };
}

describe("runs that lose their claim", () => {
  let fixture: StoreFixture | undefined;

  beforeEach(async () => {
    await globalCounters.reset();
    for (const mock of [mockGetById, mockFindBoilerplate, mockFindProblem, mockFindVisible]) {
      mock.mockReset();
    }
    mockGetById.mockImplementation(async (id: string) => makeProblemDetail(id));
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  async function setup(judge0: ReturnType<typeof heldJudge0>) {
    const inner = new MemoryRoomStore();
    fixture = await createStoreFixture({
      store: wrapStoreForPurity(inner),
      createWith: inner,
      deps: { judge0Client: judge0 },
    });
    await fixture.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    const alice = await fixture.join("Alice");
    const bob = await fixture.join("Bob");
    return { f: fixture, alice, bob };
  }

  /** Holds the boilerplate read, so the run waits before its claim renewal. */
  function holdBoilerplate() {
    const gate = createDeferred<BoilerplateTemplate>();
    mockFindBoilerplate.mockReturnValueOnce(gate.promise);
    return () => gate.resolve(makeBoilerplate(OLD_PROBLEM_ID));
  }

  /** Resolves once the server has rejected a later run from `client`. Needs an active run. */
  async function roundTrip(client: ClientSocket): Promise<void> {
    const rejected = waitForEvent<{ reason: string }>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.CODE_RUN);
    expect((await rejected).reason).toBe("Execution already in progress.");
  }

  it("sends problem changed to the room instead of a stale run's compile error", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    await f.setRoom((room) => room.switchProblem(NEW_PROBLEM_ID, 1));
    const errors = [alice, bob].map((client) =>
      waitForEvent<ExecutionError>(client, SocketEvents.EXECUTION_ERROR),
    );
    judge0.release();

    const received = await Promise.all(errors);
    const changed = { ...PROBLEM_CHANGED, stateVersion: (await f.room()).version };
    expect(received).toEqual([changed, changed]);
  });

  it("says problem changed when a switch takes the claim before Judge0", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const releaseBoilerplate = holdBoilerplate();

    const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
    alice.emit(SocketEvents.CODE_RUN);
    await started;
    await f.setRoom((room) => room.switchProblem(NEW_PROBLEM_ID, 1));
    const errors = [alice, bob].map((client) =>
      waitForEvent<ExecutionError>(client, SocketEvents.EXECUTION_ERROR),
    );
    releaseBoilerplate();

    const received = await Promise.all(errors);
    const changed = { ...PROBLEM_CHANGED, stateVersion: (await f.room()).version };
    expect(received).toEqual([changed, changed]);
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("says the run expired when a re-select of the same problem clears its claim", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const releaseBoilerplate = holdBoilerplate();

    const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
    alice.emit(SocketEvents.CODE_RUN);
    await started;
    await f.setRoom((room) => room.switchProblem(OLD_PROBLEM_ID, 1));
    const errors = [alice, bob].map((client) =>
      waitForEvent<ExecutionError>(client, SocketEvents.EXECUTION_ERROR),
    );
    releaseBoilerplate();

    const received = await Promise.all(errors);
    const expired = { ...CLAIM_EXPIRED, stateVersion: (await f.room()).version };
    expect(received).toEqual([expired, expired]);
  });

  it("tells the room when the run goes stale as it starts", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const starts = [alice, bob].map((client) =>
      waitForEvent<ExecutionStartedPayload>(client, SocketEvents.EXECUTION_STARTED),
    );

    alice.emit(SocketEvents.CODE_RUN);

    const staleMs = (await f.room()).executionStaleMs;
    for (const started of await Promise.all(starts)) {
      expect(started.executionType).toBe("run");
      expect(started.executionStaleInMs).toBeGreaterThan(staleMs - 2_000);
      expect(started.executionStaleInMs).toBeLessThanOrEqual(staleMs);
    }
  });

  it("sends the room the new stale time after the claim renewal", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const releaseBoilerplate = holdBoilerplate();

    const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
    alice.emit(SocketEvents.CODE_RUN);
    await started;
    await f.setRoom((room) => {
      room.executionStartedAt = new Date(Date.now() - 20_000);
    });
    const renewals = [alice, bob].map((client) =>
      waitForEvent<ExecutionRenewedPayload>(client, SocketEvents.EXECUTION_RENEWED),
    );
    releaseBoilerplate();

    const staleMs = (await f.room()).executionStaleMs;
    for (const renewed of await Promise.all(renewals)) {
      expect(renewed.executionStaleInMs).toBeGreaterThan(staleMs - 2_000);
      expect(renewed.executionStaleInMs).toBeLessThanOrEqual(staleMs);
    }
    judge0.release();
  });

  it("marks a lost claim at renewal as still active and sends it to the requester only", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const releaseBoilerplate = holdBoilerplate();
    const bobErrors = collect<ExecutionError>(bob, SocketEvents.EXECUTION_ERROR);

    const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
    alice.emit(SocketEvents.CODE_RUN);
    await started;
    await f.setRoom((room) => room.startExecution());
    const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
    releaseBoilerplate();

    const lost = await error;
    expect(lost).toEqual({
      ...CLAIM_LOST,
      isRunStillActive: true,
      stateVersion: (await f.room()).version,
    });
    await roundTrip(bob);
    expect(bobErrors).toEqual([]);
    expect(judge0.submit).not.toHaveBeenCalled();
  });

  it("sends claim lost, not a stale run's compile error, while a newer run is active", async () => {
    const judge0 = heldJudge0(COMPILE_ERROR);
    const { f, alice, bob } = await setup(judge0);
    const bobErrors = collect<ExecutionError>(bob, SocketEvents.EXECUTION_ERROR);

    alice.emit(SocketEvents.CODE_RUN);
    await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
    await f.setRoom((room) => room.startExecution());
    const error = waitForEvent<ExecutionError>(alice, SocketEvents.EXECUTION_ERROR);
    judge0.release();

    const lost = await error;
    expect(lost).toEqual({
      ...CLAIM_LOST,
      isRunStillActive: true,
      stateVersion: (await f.room()).version,
    });
    await roundTrip(bob);
    expect(bobErrors).toEqual([]);
  });
});

describe("room sync during a run", () => {
  let fixture: StoreFixture | undefined;

  beforeEach(() => {
    mockGetById.mockReset();
    mockGetById.mockImplementation(async (id: string) => makeProblemDetail(id));
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  /** Joins a client and returns its room sync. `runAgeMs` maps the stale limit to a run age. */
  async function syncOnJoin(runAgeMs?: (staleMs: number) => number): Promise<RoomState> {
    const inner = new MemoryRoomStore();
    fixture = await createStoreFixture({ store: wrapStoreForPurity(inner), createWith: inner });
    await fixture.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
      if (!runAgeMs) return;
      room.startExecution();
      room.executionStartedAt = new Date(Date.now() - runAgeMs(room.executionStaleMs));
    });
    const client = await fixture.connect();
    const sync = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    return sync;
  }

  it("tells a joining client how long until the active run goes stale", async () => {
    const sync = await syncOnJoin(() => 10_000);
    const remainingMs = ((await fixture?.room())?.executionStaleMs ?? 0) - 10_000;

    expect(sync.executionInProgress).toBe(true);
    expect(sync.executionStaleInMs).toBeGreaterThan(remainingMs - 2_000);
    expect(sync.executionStaleInMs).toBeLessThanOrEqual(remainingMs);
  });

  it("leaves the stale time out when no run is active", async () => {
    const sync = await syncOnJoin();

    expect(sync.executionInProgress).toBe(false);
    expect(sync).not.toHaveProperty("executionStaleInMs");
  });

  it("leaves the stale time out once the run is stale", async () => {
    const sync = await syncOnJoin((staleMs) => staleMs + 1_000);

    expect(sync.executionInProgress).toBe(false);
    expect(sync).not.toHaveProperty("executionStaleInMs");
  });
});

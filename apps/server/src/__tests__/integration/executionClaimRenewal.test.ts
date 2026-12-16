import type { ExecutionError, ExecutionRenewedPayload, RunResult } from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperationLimiter } from "../../lib/operationLimiter.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  acceptedJudge0Response,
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

// A short stale window makes the claim renew every 300ms.
const STALE_MS = 900;
const RENEW_INTERVAL_MS = STALE_MS / 3;

const CLAIM_EXPIRED: ExecutionError = {
  errorType: ExecutionErrorType.API_ERROR,
  message: "The run expired or the problem was selected again. Run it again.",
};
const PROBLEM_CHANGED: ExecutionError = {
  errorType: ExecutionErrorType.API_ERROR,
  message: "The problem changed during the run. Run it again.",
};
const EXECUTION_UNAVAILABLE: ExecutionError = {
  errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
  message: "The code runner isn't available right now. Your code is safe. Try again in a minute.",
};

type Judge0Submit = (source: string) => Promise<ReturnType<typeof acceptedJudge0Response>>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Judge0 stub whose calls wait for `release`, then answer with `answer`. */
function heldJudge0(answer: Judge0Submit = async (source) => acceptedJudge0Response(source)) {
  const gate = createDeferred<void>();
  const submit = vi.fn(async (source: string) => {
    await gate.promise;
    return answer(source);
  });
  return { submit, release: () => gate.resolve() };
}

/** A Judge0 limiter whose only slot is busy until `release`, so a new run waits in its queue. */
function busyLimiter() {
  const limiter = new OperationLimiter({ name: "judge0", maxInFlight: 1, maxQueue: 5 });
  const gate = createDeferred<void>();
  void limiter.run(() => gate.promise);
  return { limiter, release: () => gate.resolve() };
}

describe("execution claim renewal", () => {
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

  async function setup(options: { submit: Judge0Submit; limiter?: OperationLimiter }) {
    const inner = new MemoryRoomStore();
    const updates = vi.spyOn(inner, "update");
    fixture = await createStoreFixture({
      store: wrapStoreForPurity(inner),
      createWith: inner,
      deps: {
        judge0Client: { submit: options.submit },
        operationLimiters: options.limiter ? { judge0: options.limiter } : undefined,
      },
    });
    await fixture.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
      room.executionStaleMs = STALE_MS;
    });
    const alice = await fixture.join("Alice");
    const bob = await fixture.join("Bob");
    const clients = [alice, bob];
    return {
      f: fixture,
      alice,
      bob,
      updates,
      renewals: clients.map((c) =>
        collect<ExecutionRenewedPayload>(c, SocketEvents.EXECUTION_RENEWED),
      ),
      errors: clients.map((c) => collect<ExecutionError>(c, SocketEvents.EXECUTION_ERROR)),
      results: clients.map((c) => collect<RunResult>(c, SocketEvents.EXECUTION_RESULT)),
    };
  }

  async function startRun(alice: ClientSocket): Promise<void> {
    const started = waitForEvent(alice, SocketEvents.EXECUTION_STARTED);
    alice.emit(SocketEvents.CODE_RUN);
    await started;
  }

  /** Resolves once the server has rejected a later run from `client`. Needs an active run. */
  async function roundTrip(client: ClientSocket): Promise<void> {
    const rejected = waitForEvent<{ reason: string }>(client, SocketEvents.EVENT_REJECTED);
    client.emit(SocketEvents.CODE_RUN);
    expect((await rejected).reason).toBe("Alice is already running the code.");
  }

  it("keeps a queued run locked past the stale window, then delivers its result", async () => {
    const judge0 = vi.fn<Judge0Submit>(async (source) => acceptedJudge0Response(source));
    const queue = busyLimiter();
    const { alice, bob, renewals, errors, results } = await setup({
      submit: judge0,
      limiter: queue.limiter,
    });

    await startRun(alice);
    await sleep(STALE_MS * 2.5);

    for (const payloads of renewals) {
      expect(payloads.length).toBeGreaterThanOrEqual(3);
      for (const renewed of payloads) {
        expect(renewed.executionStaleInMs).toBeGreaterThan(STALE_MS - 200);
        expect(renewed.executionStaleInMs).toBeLessThanOrEqual(STALE_MS);
      }
    }
    expect(judge0).not.toHaveBeenCalled();
    await roundTrip(bob);

    queue.release();
    await vi.waitFor(() => expect(results.map((r) => r.length)).toEqual([1, 1]));
    expect(results[0][0].passed).toBe(1);
    expect(errors).toEqual([[], []]);
  });

  it("refuses a renewal once the claim went stale and sends the room 1 error", async () => {
    const judge0 = vi.fn<Judge0Submit>(async (source) => acceptedJudge0Response(source));
    const queue = busyLimiter();
    const { f, alice, renewals, errors, results } = await setup({
      submit: judge0,
      limiter: queue.limiter,
    });

    await startRun(alice);
    await f.setRoom((room) => {
      room.executionStartedAt = new Date(Date.now() - STALE_MS - 100);
    });
    // A renewal already in flight can still land once.
    await sleep(RENEW_INTERVAL_MS / 2);
    const renewalCount = renewals[0].length;
    await sleep(RENEW_INTERVAL_MS * 3);
    expect(renewals[0]).toHaveLength(renewalCount);

    queue.release();
    await vi.waitFor(() => expect(errors.map((e) => e.length)).toEqual([1, 1]));
    await sleep(RENEW_INTERVAL_MS);

    const expired = { ...CLAIM_EXPIRED, stateVersion: (await f.room()).version };
    expect(errors).toEqual([[expired], [expired]]);
    expect(results).toEqual([[], []]);
    expect(judge0).not.toHaveBeenCalled();
    expect((await f.room()).submissionsUsed).toBe(1);
    expect((await globalCounters.getStore().getUsageSnapshot()).judge0).toBe(0);
  });

  describe("stops renewing once the run ends", () => {
    type Setup = Awaited<ReturnType<typeof setup>>;

    /** Waits 3 intervals and checks that no renewal ran or was sent. */
    async function expectNoRenewals(run: Setup): Promise<void> {
      const counts = run.renewals.map((r) => r.length);
      const updateCount = run.updates.mock.calls.length;
      await sleep(RENEW_INTERVAL_MS * 3);
      expect(run.renewals.map((r) => r.length)).toEqual(counts);
      expect(run.updates.mock.calls.length).toBe(updateCount);
    }

    /** Starts a run held in Judge0 and waits for its first timed renewal. */
    async function runHeldInJudge0(answer?: Judge0Submit) {
      const judge0 = heldJudge0(answer);
      const run = await setup({ submit: judge0.submit });
      await startRun(run.alice);
      await vi.waitFor(() => expect(judge0.submit).toHaveBeenCalled());
      const renewalCount = run.renewals[0].length;
      await vi.waitFor(() => expect(run.renewals[0].length).toBeGreaterThan(renewalCount));
      return { ...run, release: judge0.release };
    }

    it("after a result", async () => {
      const run = await runHeldInJudge0();

      run.release();
      await vi.waitFor(() => expect(run.results.map((r) => r.length)).toEqual([1, 1]));

      await expectNoRenewals(run);
      expect(run.errors).toEqual([[], []]);
    });

    it("after a Judge0 failure", async () => {
      const run = await runHeldInJudge0(async () => {
        throw new Error("judge0 down");
      });

      run.release();
      await vi.waitFor(() => expect(run.errors.map((e) => e.length)).toEqual([1, 1]));

      await expectNoRenewals(run);
      expect(run.errors[0][0].errorType).toBe(ExecutionErrorType.RUNNER_UNAVAILABLE);
    });

    it("after the claim is lost to a problem switch", async () => {
      const run = await runHeldInJudge0();

      await run.f.setRoom((room) => room.switchProblem(NEW_PROBLEM_ID, 1));
      run.release();
      await vi.waitFor(() => expect(run.errors.map((e) => e.length)).toEqual([1, 1]));

      await expectNoRenewals(run);
      const changed = { ...PROBLEM_CHANGED, stateVersion: (await run.f.room()).version };
      expect(run.errors).toEqual([[changed], [changed]]);
      expect(run.results).toEqual([[], []]);
    });

    it("after a renewal store failure, which ends the run with a room error", async () => {
      const run = await runHeldInJudge0();

      run.updates.mockRejectedValueOnce(new Error("store down"));
      const failedAt = run.updates.mock.calls.length;
      await vi.waitFor(() => expect(run.updates.mock.calls.length).toBeGreaterThan(failedAt));
      run.release();
      await vi.waitFor(() => expect(run.errors.map((e) => e.length)).toEqual([1, 1]));

      await expectNoRenewals(run);
      // Sent after the finish commits.
      const unavailable = { ...EXECUTION_UNAVAILABLE, stateVersion: (await run.f.room()).version };
      expect(run.errors).toEqual([[unavailable], [unavailable]]);
      expect(run.results).toEqual([[], []]);
    });
  });
});

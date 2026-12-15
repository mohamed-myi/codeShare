import type { ExecutionError, ExecutionStartedPayload, RunResult } from "@codeshare/shared";
import { ExecutionErrorType, executionErrorSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  collect,
  createGatedIpLimiter,
  createHeldJudge0,
  createStoreFixture,
  makeBoilerplate,
  makeProblem,
  makeVisibleCase,
  OLD_PROBLEM_ID,
  type StoreFixture,
} from "../helpers/storeHandlerFixture.js";

// AC-L43a: a refused second run names the person who started the run in progress, both when the
// auth middleware refuses the event and when the claim refuses the later of 2 racing presses.
// AC-L43b: in the race, the refusal goes only to the refused person, with isRunStillActive: true
// and no stateVersion, so the starter's execution:started still applies on their client.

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

const NO_STARTER_TEXT = "Execution already in progress.";

function refusalText(displayName: string, executionType: "run" | "submit"): string {
  return executionType === "run"
    ? `${displayName} is already running the code.`
    : `${displayName} is already submitting the code.`;
}

describe.each(STORES)("a refused second run names the starter: %s", (_name, makeStore) => {
  let fixture: StoreFixture | undefined;
  const logger = createLogger("silent");
  const info = vi.spyOn(logger, "info");

  beforeEach(async () => {
    await globalCounters.reset();
    info.mockClear();
    for (const mock of [mockGetById, mockFindBoilerplate, mockFindProblem, mockFindVisible]) {
      mock.mockReset();
    }
    mockGetById.mockResolvedValue(null);
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  async function setup(
    names: string[],
    deps: Parameters<typeof createStoreFixture>[0]["deps"] = {},
  ) {
    const f = await createStoreFixture({ store: makeStore(), deps, logger });
    fixture = f;
    const clients: ClientSocket[] = [];
    for (const name of names) clients.push(await f.join(name));
    await f.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    return { f, clients };
  }

  async function rejectedReason(client: ClientSocket, event: string): Promise<string> {
    const rejected = waitForEvent<{ reason: string }>(client, SocketEvents.EVENT_REJECTED);
    client.emit(event);
    return (await rejected).reason;
  }

  describe("when the auth middleware refuses the event (AC-L43a)", () => {
    it.each([
      ["Run", "Run", "run", SocketEvents.CODE_RUN, SocketEvents.CODE_RUN],
      ["Run", "Submit", "run", SocketEvents.CODE_RUN, SocketEvents.CODE_SUBMIT],
      ["Submit", "Run", "submit", SocketEvents.CODE_SUBMIT, SocketEvents.CODE_RUN],
      ["Submit", "Submit", "submit", SocketEvents.CODE_SUBMIT, SocketEvents.CODE_SUBMIT],
    ] as const)("names Alex when Alex pressed %s and Blair presses %s", async (_a, _b, type, startEvent, laterEvent) => {
      const judge0 = createHeldJudge0();
      const {
        clients: [alex, blair],
      } = await setup(["Alex", "Blair"], { judge0Client: judge0 });
      const started = waitForEvent(blair, SocketEvents.EXECUTION_STARTED);
      alex.emit(startEvent);
      await started;

      const reason = await rejectedReason(blair, laterEvent);

      expect(reason).toBe(refusalText("Alex", type));
      const result = waitForEvent(alex, SocketEvents.EXECUTION_RESULT);
      judge0.releaseAll();
      await result;
    });

    it("names the starter to the starter too", async () => {
      const judge0 = createHeldJudge0();
      const {
        clients: [alex],
      } = await setup(["Alex", "Blair"], { judge0Client: judge0 });
      const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
      alex.emit(SocketEvents.CODE_RUN);
      await started;

      expect(await rejectedReason(alex, SocketEvents.CODE_RUN)).toBe(refusalText("Alex", "run"));
      const result = waitForEvent(alex, SocketEvents.EXECUTION_RESULT);
      judge0.releaseAll();
      await result;
    });

    it("keeps the old text when the room doesn't know who started the run", async () => {
      const judge0 = createHeldJudge0();
      const {
        f,
        clients: [, blair],
      } = await setup(["Alex", "Blair"], { judge0Client: judge0 });
      await f.setRoom((room) => {
        room.startExecution(null);
      });

      expect(await rejectedReason(blair, SocketEvents.CODE_RUN)).toBe(NO_STARTER_TEXT);
    });

    it("still refuses with the room limit text when no run is active", async () => {
      const {
        f,
        clients: [, blair],
      } = await setup(["Alex", "Blair"]);
      await f.setRoom((room) => {
        room.submissionLimit = 1;
        room.submissionsUsed = 1;
      });

      expect(await rejectedReason(blair, SocketEvents.CODE_RUN)).toBe(
        "Session execution limit reached (1/1).",
      );
    });
  });

  describe("when 2 presses race and the claim refuses the later one (AC-L43a, AC-L43b)", () => {
    async function race(aliceEvent: string, bobEvent: string) {
      const judge0 = createHeldJudge0();
      const ip = createGatedIpLimiter("judge0-exec");
      const {
        f,
        clients: [alice, bob],
      } = await setup(["Alice", "Bob"], { judge0Client: judge0, ipRateLimiter: ip.limiter });
      const people = [
        { name: "Alice", client: alice, event: aliceEvent },
        { name: "Bob", client: bob, event: bobEvent },
      ];
      const started = people.map(({ client }) =>
        collect<ExecutionStartedPayload & { stateVersion?: number }>(
          client,
          SocketEvents.EXECUTION_STARTED,
        ),
      );
      const errors = people.map(({ client }) =>
        collect<ExecutionError>(client, SocketEvents.EXECUTION_ERROR),
      );
      const rejected = people.map(({ client }) => collect(client, SocketEvents.EVENT_REJECTED));

      alice.emit(aliceEvent);
      bob.emit(bobEvent);
      await vi.waitFor(() => expect(ip.gatedCalls()).toBe(2));
      ip.open();
      await vi.waitFor(() => expect(errors.flat()).toHaveLength(1));
      await vi.waitFor(() => expect(started.map((s) => s.length)).toEqual([1, 1]));

      const refusedIndex = errors[0].length === 1 ? 0 : 1;
      const winnerIndex = 1 - refusedIndex;
      return { f, judge0, people, started, errors, rejected, refusedIndex, winnerIndex };
    }

    it.each([
      ["2 Runs", SocketEvents.CODE_RUN, SocketEvents.CODE_RUN],
      ["a Run and a Submit", SocketEvents.CODE_RUN, SocketEvents.CODE_SUBMIT],
      ["2 Submits", SocketEvents.CODE_SUBMIT, SocketEvents.CODE_SUBMIT],
    ])("sends the refused person the starter's name for %s", async (_label, aliceEvent, bobEvent) => {
      const run = await race(aliceEvent, bobEvent);
      const winner = run.people[run.winnerIndex];
      const startedPayload = run.started[run.refusedIndex][0];
      expect(startedPayload.startedBy).toBe(winner.name);
      const winnerType = winner.event === SocketEvents.CODE_SUBMIT ? "submit" : "run";
      expect(startedPayload.executionType).toBe(winnerType);

      const refusal = run.errors[run.refusedIndex][0];
      expect(refusal).toEqual({
        errorType: ExecutionErrorType.ROOM_LIMIT,
        message: refusalText(winner.name, winnerType),
        isRunStillActive: true,
      });
      expect(refusal).not.toHaveProperty("stateVersion");
      expect(executionErrorSchema.safeParse(refusal).success).toBe(true);

      const result = waitForEvent<RunResult>(winner.client, SocketEvents.EXECUTION_RESULT);
      run.judge0.releaseAll();
      await result;
      expect(run.judge0.submit).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "execution_rejected", reason: "run_active" }),
      );
      expect(JSON.stringify(info.mock.calls)).not.toContain(winner.name);
    });

    it("sends the refusal only to the refused person", async () => {
      const run = await race(SocketEvents.CODE_RUN, SocketEvents.CODE_RUN);
      const result = waitForEvent<RunResult>(
        run.people[run.winnerIndex].client,
        SocketEvents.EXECUTION_RESULT,
      );
      run.judge0.releaseAll();
      await result;
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(run.errors[run.winnerIndex]).toEqual([]);
      expect(run.errors[run.refusedIndex]).toHaveLength(1);
      expect(run.rejected).toEqual([[], []]);
    });

    it("leaves the starter's run state in place, so the refused person can follow it", async () => {
      const run = await race(SocketEvents.CODE_RUN, SocketEvents.CODE_RUN);
      const refused = run.people[run.refusedIndex];

      const room = await run.f.room();
      expect(room.executionInProgress).toBe(true);
      expect(room.executionStartedBy).toEqual({
        displayName: run.people[run.winnerIndex].name,
        executionType: "run",
      });

      // The run's result still reaches the refused person.
      const result = waitForEvent<RunResult>(refused.client, SocketEvents.EXECUTION_RESULT);
      run.judge0.releaseAll();
      expect((await result).passed).toBe(1);
      expect((await run.f.room()).submissionsUsed).toBe(1);
    });
  });
});

import type { Hint, HintErrorPayload, HintPendingPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { OperationLimiter } from "../../lib/operationLimiter.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import {
  createGates,
  gatedStream,
  HINT_PROBLEM_ID,
  HINT_STORE_VARIANTS,
  type HintRoom,
  type HintRoomOptions,
  type HintUi,
  hintTestProblem,
  isLocked,
  OTHER_PROBLEM_ID,
  setupHintRoom,
  withFailingUpdates,
} from "../helpers/hintTestHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";

const mockFindProblemById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: { findByProblemAndLanguage: vi.fn().mockResolvedValue(null) },
  problemRepository: { findById: mockFindProblemById, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

const logger = createLogger("silent");
const FAILED_MESSAGE = "Failed to retrieve hint. Please try again.";
const PROBLEM_CHANGED = "The problem changed before the hint was ready. Request a new hint.";

let active: HintRoom | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  mockFindProblemById.mockReset();
  await active?.cleanup();
  active = undefined;
});

async function openRoom(options: Omit<HintRoomOptions, "logger">): Promise<HintRoom> {
  mockFindProblemById.mockResolvedValue(hintTestProblem);
  active = await setupHintRoom({ logger, ...options });
  return active;
}

function llmDeps(streamCompletion: () => AsyncGenerator<string>) {
  return {
    findStoredHint: vi.fn(async (): Promise<Hint | null> => null),
    groqClient: { streamCompletion: vi.fn(streamCompletion) },
    enableLLMHintFallback: true,
  };
}

/** Alice asks, Bob approves. */
async function approvedRequest(room: HintRoom): Promise<void> {
  const [alice, bob] = room.clients;
  const pending = waitForEvent<HintPendingPayload>(bob, SocketEvents.HINT_PENDING);
  alice.emit(SocketEvents.HINT_REQUEST);
  const { requestId } = await pending;
  bob.emit(SocketEvents.HINT_APPROVE, { requestId });
}

async function bothAnswered(uis: HintUi[]): Promise<void> {
  for (const ui of uis) {
    await vi.waitFor(() => expect(ui.done.length + ui.errors.length).toBeGreaterThan(0));
  }
}

describe.each(HINT_STORE_VARIANTS)("hint delivery on the store ($name)", ({ makeStore }) => {
  it("a provider failure mid-stream refunds once and tells both users", async () => {
    const deps = llmDeps(async function* () {
      yield "Partial ";
      throw new Error("stream broke");
    });
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps,
      arrange: (target) => {
        target.hintLimit = 3;
        target.hintsUsed = 1;
        target.llmCallsUsed = 4;
      },
    });

    await approvedRequest(room);
    await bothAnswered(room.uis);

    for (const ui of room.uis) {
      expect(ui.errors).toEqual(["Failed to generate hint. Please try again."]);
      expect(isLocked(ui)).toBe(false);
    }
    const saved = await room.readRoom();
    expect(saved.hintsUsed).toBe(1);
    expect(saved.llmCallsUsed).toBe(4);
    expect(saved.hintStreaming).toBe(false);
    expect(saved.hintHistory).toEqual([]);
  });

  it("a policy-blocked stream after chunks unlocks both users", async () => {
    const deps = llmDeps(async function* () {
      yield "def solve(nums):\n";
      yield "    return sorted(nums)";
    });
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"], deps });

    await approvedRequest(room);
    await bothAnswered(room.uis);

    for (const ui of room.uis) {
      expect(ui.errors).toEqual(["Generated hint was blocked by the output policy."]);
      expect(isLocked(ui)).toBe(false);
    }
    expect((await room.readRoom()).hintsUsed).toBe(0);
  });

  it("the approver leaving mid-stream still tells the requester when the stream fails", async () => {
    const gated = gatedStream(["Think "], new Error("stream broke"));
    const deps = llmDeps(gated.stream);
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"], deps });
    const [aliceUi] = room.uis;

    await approvedRequest(room);
    await vi.waitFor(() => expect(deps.groqClient.streamCompletion).toHaveBeenCalled());
    room.clients[1].disconnect();
    gated.release();
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(aliceUi.errors).toEqual(["Failed to generate hint. Please try again."]);
    expect(isLocked(aliceUi)).toBe(false);
    expect((await room.readRoom()).hintStreaming).toBe(false);
    expect((await room.readRoom()).hintsUsed).toBe(0);
  });

  it("the requester leaving mid-stream still delivers to the approver and records it", async () => {
    const gated = gatedStream(["Think about ", "complements."]);
    const deps = llmDeps(gated.stream);
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"], deps });
    const [, bobUi] = room.uis;

    await approvedRequest(room);
    await vi.waitFor(() => expect(deps.groqClient.streamCompletion).toHaveBeenCalled());
    room.clients[0].disconnect();
    gated.release();
    await vi.waitFor(() => expect(bobUi.done).toHaveLength(1));

    expect(bobUi.done[0]).toEqual({
      fullHint: "Think about complements.",
      hintsRemaining: 1,
      // The disconnect's own commits may land after the finish.
      stateVersion: expect.any(Number),
      problemId: HINT_PROBLEM_ID,
    });
    expect(isLocked(bobUi)).toBe(false);
    expect((await room.readRoom()).hintHistory).toEqual(["Think about complements."]);
    expect((await room.readRoom()).hintStreaming).toBe(false);
  });

  it("a problem switch before the LLM claim reaches both users and reserves nothing", async () => {
    const deps = llmDeps(async function* () {
      yield "Old hint";
    });
    const problems = createGates<typeof hintTestProblem>();
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"], deps });
    mockFindProblemById.mockImplementation(problems.wait);

    await approvedRequest(room);
    await vi.waitFor(() => expect(problems.waiting()).toBe(1));
    await switchProblem(room);
    problems.releaseNext(hintTestProblem);
    await bothAnswered(room.uis);

    for (const ui of room.uis) expect(ui.errors).toEqual([PROBLEM_CHANGED]);
    expect(deps.groqClient.streamCompletion).not.toHaveBeenCalled();
    const saved = await room.readRoom();
    expect([saved.hintsUsed, saved.llmCallsUsed, saved.hintStreaming]).toEqual([0, 0, false]);
  });

  it("a problem switch before a stored hint is recorded reaches both users", async () => {
    const lookups = createGates<Hint | null>();
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint: lookups.wait },
    });

    await approvedRequest(room);
    await vi.waitFor(() => expect(lookups.waiting()).toBe(1));
    await switchProblem(room);
    lookups.releaseNext({ id: "h1", problemId: HINT_PROBLEM_ID, hintText: "Old", orderIndex: 1 });
    await bothAnswered(room.uis);

    for (const ui of room.uis) expect(ui.errors).toEqual([PROBLEM_CHANGED]);
    expect((await room.readRoom()).hintHistory).toEqual([]);
  });

  it("a rejected quota reserve releases the claim and tells both users", async () => {
    vi.spyOn(globalCounters, "reserveLLMCall").mockResolvedValue(false);
    const deps = llmDeps(async function* () {
      yield "Unused";
    });
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps,
      arrange: (target) => {
        target.llmCallsUsed = 3;
      },
    });

    await approvedRequest(room);
    await bothAnswered(room.uis);

    for (const ui of room.uis) {
      expect(ui.errors).toEqual(["Daily AI hint limit reached. Please try again tomorrow."]);
    }
    expect(deps.groqClient.streamCompletion).not.toHaveBeenCalled();
    const saved = await room.readRoom();
    expect([saved.hintsUsed, saved.llmCallsUsed, saved.hintStreaming]).toEqual([0, 3, false]);
  });

  it("a throwing quota reserve releases the claim before it answers", async () => {
    vi.spyOn(globalCounters, "reserveLLMCall").mockRejectedValueOnce(new Error("counter down"));
    const deps = llmDeps(async function* () {
      yield "Second try";
    });
    const room = await openRoom({ store: makeStore(), userNames: ["Alice"], deps });
    const [alice] = room.clients;
    const [aliceUi] = room.uis;

    alice.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(aliceUi.errors).toEqual([FAILED_MESSAGE]));
    alice.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(aliceUi.done).toHaveLength(1));

    expect(aliceUi.done[0]?.fullHint).toBe("Second try");
    expect((await room.readRoom()).llmCallsUsed).toBe(1);
  });

  it("sends the error after a throwing quota reserve with the release's version", async () => {
    vi.spyOn(globalCounters, "reserveLLMCall").mockRejectedValueOnce(new Error("counter down"));
    const deps = llmDeps(async function* () {
      yield "Unused";
    });
    const room = await openRoom({ store: makeStore(), userNames: ["Alice"], deps });
    const [alice] = room.clients;
    const error = waitForEvent<HintErrorPayload>(alice, SocketEvents.HINT_ERROR);

    alice.emit(SocketEvents.HINT_REQUEST);

    expect((await error).message).toBe(FAILED_MESSAGE);
    // A late error with no version would clear a newer request on the client.
    expect((await error).stateVersion).toBe((await room.readRoom()).version);
    expect((await room.readRoom()).hintStreaming).toBe(false);
  });

  it("a room destroyed mid-stream still answers both users", async () => {
    const gated = gatedStream(["Think about complements."]);
    const deps = llmDeps(gated.stream);
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"], deps });

    await approvedRequest(room);
    await vi.waitFor(() => expect(deps.groqClient.streamCompletion).toHaveBeenCalled());
    await room.destroyRoom();
    gated.release();
    await bothAnswered(room.uis);

    for (const ui of room.uis) {
      expect(ui.errors).toEqual(["This room is no longer available."]);
      expect(ui.done).toEqual([]);
      expect(isLocked(ui)).toBe(false);
    }
  });

  it("a full LLM limiter answers both users and takes no claim", async () => {
    const llmLimiter = new OperationLimiter({ name: "llm", maxInFlight: 1, maxQueue: 0 });
    let releaseSlot!: () => void;
    const busySlot = llmLimiter.run(
      () =>
        new Promise<void>((resolve) => {
          releaseSlot = resolve;
        }),
    );
    const deps = llmDeps(async function* () {
      yield "Unused";
    });
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { ...deps, operationLimiters: { llm: llmLimiter } },
    });

    await approvedRequest(room);
    await bothAnswered(room.uis);
    releaseSlot();
    await busySlot;

    for (const ui of room.uis) {
      expect(ui.errors).toEqual(["AI hint service is busy. Try again in 1 minute."]);
    }
    expect(deps.groqClient.streamCompletion).not.toHaveBeenCalled();
    const saved = await room.readRoom();
    expect([saved.hintsUsed, saved.llmCallsUsed, saved.hintStreaming]).toEqual([0, 0, false]);
  });

  it("a second LLM request for a delivered hint index gets a clear error", async () => {
    const deps = llmDeps(async function* () {
      yield "First hint";
    });
    const problems = createGates<typeof hintTestProblem>();
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice"],
      deps,
      arrange: (target) => {
        target.hintLimit = 3;
      },
    });
    mockFindProblemById.mockImplementation(problems.wait);
    const [alice] = room.clients;
    const [aliceUi] = room.uis;

    alice.emit(SocketEvents.HINT_REQUEST);
    alice.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(problems.waiting()).toBe(2));
    problems.releaseNext(hintTestProblem);
    await vi.waitFor(() => expect(aliceUi.done).toHaveLength(1));
    problems.releaseNext(hintTestProblem);
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(aliceUi.errors).toEqual(["That hint was already delivered. Request another hint."]);
    expect(deps.groqClient.streamCompletion).toHaveBeenCalledTimes(1);
    const saved = await room.readRoom();
    expect([saved.hintsUsed, saved.llmCallsUsed]).toEqual([1, 1]);
    expect(saved.hintHistory).toEqual(["First hint"]);
  });
});

describe("hint delivery when the store rejects", () => {
  function failingRoom(
    deps: ReturnType<typeof llmDeps>,
    options: Pick<HintRoomOptions, "arrange"> & { userNames?: string[] } = {},
  ) {
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const userNames = options.userNames ?? ["Alice", "Bob"];
    const open = () =>
      openRoom({ store: failing.store, userNames, deps, arrange: options.arrange });
    return { failing, open };
  }

  it("answers both users and refunds when the final update fails once", async () => {
    const gated = gatedStream(["A hint"]);
    const deps = llmDeps(gated.stream);
    const { failing, open } = failingRoom(deps);
    const room = await open();

    await approvedRequest(room);
    await vi.waitFor(() => expect(deps.groqClient.streamCompletion).toHaveBeenCalled());
    failing.failNextUpdates(1);
    gated.release();
    await bothAnswered(room.uis);

    for (const ui of room.uis) {
      expect(ui.errors).toEqual([FAILED_MESSAGE]);
      expect(isLocked(ui)).toBe(false);
    }
    const saved = await room.readRoom();
    expect([saved.hintsUsed, saved.llmCallsUsed, saved.hintStreaming]).toEqual([0, 0, false]);
  });

  it("leaves the claim to go stale when the release fails too", async () => {
    const gated = gatedStream(["A hint"]);
    const deps = llmDeps(gated.stream);
    const { failing, open } = failingRoom(deps, {
      arrange: (target) => {
        target.hintStreamStaleMs = 200;
      },
    });
    const room = await open();

    await approvedRequest(room);
    await vi.waitFor(() => expect(deps.groqClient.streamCompletion).toHaveBeenCalled());
    failing.failNextUpdates(2);
    gated.release();
    await bothAnswered(room.uis);
    for (const ui of room.uis) expect(ui.errors).toEqual([FAILED_MESSAGE]);
    expect((await room.readRoom()).hintStreaming).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 300));
    await approvedRequest(room);
    await vi.waitFor(() => expect(room.uis[0].done).toHaveLength(1));
    expect(room.uis[0].done[0]?.hintsRemaining).toBe(0);
    expect((await room.readRoom()).hintStreaming).toBe(false);
  });

  it("answers the requester when the claim update fails", async () => {
    const deps = llmDeps(async function* () {
      yield "Unused";
    });
    const problems = createGates<typeof hintTestProblem>();
    const { failing, open } = failingRoom(deps, { userNames: ["Alice"] });
    const room = await open();
    mockFindProblemById.mockImplementation(problems.wait);
    const [aliceUi] = room.uis;

    room.clients[0].emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(problems.waiting()).toBe(1));
    failing.failNextUpdates(1);
    problems.releaseNext(hintTestProblem);
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(aliceUi.errors).toEqual([FAILED_MESSAGE]);
    expect((await room.readRoom()).hintsUsed).toBe(0);
    expect((await room.readRoom()).hintStreaming).toBe(false);
  });
});

// Stands in for the problem handler, through the room's store.
async function switchProblem(room: HintRoom): Promise<void> {
  await room.editRoom((target) => {
    target.switchProblem(OTHER_PROBLEM_ID, 2);
  });
}

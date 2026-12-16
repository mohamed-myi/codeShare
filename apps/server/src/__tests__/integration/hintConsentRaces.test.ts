import type { Hint, HintDeniedPayload, HintPendingPayload, RoomState } from "@codeshare/shared";
import { SocketEvents, TIMEOUTS } from "@codeshare/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import {
  createGates,
  HINT_PROBLEM_ID,
  HINT_STORE_VARIANTS,
  type HintRoom,
  type HintRoomOptions,
  hintTestProblem,
  isLocked,
  requestHint,
  setupHintRoom,
  trackHintUi,
  withFailingUpdates,
} from "../helpers/hintTestHelper.js";
import { withRoomDestroyEvents } from "../helpers/roomDestroyEvents.js";
import { createTestClient, waitForEvent } from "../helpers/socketTestHelper.js";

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
const PENDING_MESSAGE = "A hint request is already pending.";
const NOT_PENDING = { event: SocketEvents.HINT_APPROVE, reason: "No hint request is pending." };

function storedHint(text: string, orderIndex = 1): Hint {
  return { id: `h${orderIndex}`, problemId: HINT_PROBLEM_ID, hintText: text, orderIndex };
}

function settle(ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let active: HintRoom | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mockFindProblemById.mockReset();
  await active?.cleanup();
  active = undefined;
});

async function openRoom(options: Omit<HintRoomOptions, "logger">): Promise<HintRoom> {
  active = await setupHintRoom({ logger, ...options });
  return active;
}

/** Alice asks and waits until Bob sees the prompt. Returns the request id. */
function requestAsAlice(room: HintRoom): Promise<string> {
  const [alice, bob] = room.clients;
  return requestHint(alice, bob);
}

describe.each(HINT_STORE_VARIANTS)("hint consent races ($name)", ({ makeStore }) => {
  it("sends the prompt and the denial with the versions of their commits", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    // Each is sent with the room sync of the same commit.
    const syncWith = (pending: boolean) =>
      waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC, {
        accept: (sync) => (sync.pendingHintRequest !== null) === pending,
      });
    const pendingSync = syncWith(true);
    const pending = waitForEvent<HintPendingPayload>(bob, SocketEvents.HINT_PENDING);
    alice.emit(SocketEvents.HINT_REQUEST);
    const { requestId, stateVersion: pendingVersion } = await pending;
    expect(pendingVersion).toBe((await pendingSync).stateVersion);

    const deniedSync = syncWith(false);
    const denied = waitForEvent<HintDeniedPayload>(alice, SocketEvents.HINT_DENIED);
    bob.emit(SocketEvents.HINT_DENY, { requestId });

    expect((await denied).stateVersion).toBe((await deniedSync).stateVersion);
    expect((await denied).stateVersion).toBe((pendingVersion ?? 0) + 1);
  });

  it("2 concurrent approvals of one pending request deliver exactly 1 hint", async () => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestAsAlice(room);

    room.clients[1].emit(SocketEvents.HINT_APPROVE, { requestId });
    room.clients[1].emit(SocketEvents.HINT_APPROVE, { requestId });
    await vi.waitFor(() => expect(bobUi.rejected).toHaveLength(1));
    await vi.waitFor(() => expect(aliceUi.done.length + bobUi.done.length).toBe(2));
    await settle();

    expect(findStoredHint).toHaveBeenCalledTimes(1);
    expect(aliceUi.done.map((done) => done.hintsRemaining)).toEqual([1]);
    expect(bobUi.done.map((done) => done.fullHint)).toEqual(["Use a hash map"]);
    expect(bobUi.rejected).toEqual([NOT_PENDING]);
    expect((await room.readRoom()).hintsUsed).toBe(1);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
  });

  it.each([
    ["approve first", [SocketEvents.HINT_APPROVE, SocketEvents.HINT_DENY]],
    ["deny first", [SocketEvents.HINT_DENY, SocketEvents.HINT_APPROVE]],
  ])("approve racing deny resolves once (%s)", async (_label, events) => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestAsAlice(room);

    for (const event of events) room.clients[1].emit(event, { requestId });
    await vi.waitFor(() => expect(bobUi.rejected).toHaveLength(1));
    await vi.waitFor(() => expect(aliceUi.done.length + aliceUi.denied).toBe(1));
    await settle();

    const approved = aliceUi.done.length === 1;
    expect(approved).toBe(events[0] === SocketEvents.HINT_APPROVE);
    expect(bobUi.done).toHaveLength(aliceUi.done.length);
    expect(aliceUi.denied).toBe(approved ? 0 : 1);
    expect(bobUi.rejected[0]?.event).toBe(events[1]);
    expect(findStoredHint).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect((await room.readRoom()).hintsUsed).toBe(approved ? 1 : 0);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
  });

  it("a request made while one is pending is rejected and both prompts come back", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;
    await requestAsAlice(room);

    bob.emit(SocketEvents.HINT_REQUEST);
    alice.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(aliceUi.errors.length + bobUi.errors.length).toBe(2));
    await settle();

    expect(aliceUi.errors).toEqual([PENDING_MESSAGE]);
    expect(bobUi.errors).toEqual([PENDING_MESSAGE]);
    expect(aliceUi.pending && bobUi.pending).toBe(true);
    expect((await room.readRoom()).pendingHintRequest?.requestedBy).toBe(room.userIds[0]);
  });

  it.each([
    ["stored", "stored"],
    ["stored", "llm"],
    ["llm", "stored"],
    ["llm", "llm"],
  ])("with 1 hint left, %s then %s requests through consent deliver 1 hint", async (first, second) => {
    const lookups = createGates<Hint | null>();
    mockFindProblemById.mockResolvedValue(hintTestProblem);
    const streamCompletion = vi.fn(async function* () {
      yield "Think about complements.";
    });
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: {
        findStoredHint: lookups.wait,
        groqClient: { streamCompletion },
        enableLLMHintFallback: true,
      },
      arrange: (target) => {
        target.hintLimit = 1;
      },
    });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;

    const aliceRequestId = await requestAsAlice(room);
    bob.emit(SocketEvents.HINT_APPROVE, { requestId: aliceRequestId });
    await vi.waitFor(() => expect(lookups.waiting()).toBe(1));
    const bobRequestId = await requestHint(bob, alice);
    alice.emit(SocketEvents.HINT_APPROVE, { requestId: bobRequestId });
    await vi.waitFor(() => expect(lookups.waiting()).toBe(2));
    lookups.releaseNext(first === "stored" ? storedHint("Stored hint") : null);
    lookups.releaseNext(second === "stored" ? storedHint("Stored hint") : null);
    await vi.waitFor(() => expect(aliceUi.done.length + aliceUi.errors.length).toBe(2));
    await vi.waitFor(() => expect(bobUi.done.length + bobUi.errors.length).toBe(2));
    await settle();

    const saved = await room.readRoom();
    for (const ui of [aliceUi, bobUi]) {
      expect(ui.done).toHaveLength(1);
      expect(ui.done[0]?.hintsRemaining).toBe(0);
      expect(ui.errors).toHaveLength(1);
      expect(isLocked(ui)).toBe(false);
    }
    expect(saved.hintsUsed).toBe(1);
    expect(saved.hintHistory).toHaveLength(1);
    expect(saved.llmCallsUsed).toBe(streamCompletion.mock.calls.length);
    expect(saved.hintStreaming).toBe(false);
  });

  it("the approver leaving while a request is pending unlocks the requester", async () => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [alice, bob] = room.clients;
    const [aliceUi] = room.uis;
    await requestAsAlice(room);

    bob.disconnect();
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(aliceUi.errors[0]).toMatch(/left before answering/);
    expect(isLocked(aliceUi)).toBe(false);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();

    const done = waitForEvent(alice, SocketEvents.HINT_DONE);
    alice.emit(SocketEvents.HINT_REQUEST);
    await done;
    expect((await room.readRoom()).hintsUsed).toBe(1);
  });

  it("the requester leaving while a request is pending unlocks the approver", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [, bobUi] = room.uis;
    await requestAsAlice(room);
    expect(bobUi.pending).toBe(true);

    room.clients[0].disconnect();
    await vi.waitFor(() => expect(bobUi.pending).toBe(false));
    await settle();

    expect(bobUi.errors).toEqual([]);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });
});

describe.each(HINT_STORE_VARIANTS)("hint consent timeouts ($name)", ({ makeStore }) => {
  it.each([
    SocketEvents.HINT_APPROVE,
    SocketEvents.HINT_DENY,
    SocketEvents.HINT_REQUEST,
  ])("a late %s reports expiry", async (event) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const requestId = await requestAsAlice(room);
    const denial = waitForEvent<HintDeniedPayload>(room.clients[0], SocketEvents.HINT_DENIED);
    vi.setSystemTime(Date.now() + TIMEOUTS.HINT_CONSENT_MS);
    room.clients[1].emit(event, { requestId });
    expect(await denial).toMatchObject({ reason: "expired" });
  });

  it("an approval at the expiry resolves as a timeout, and the timer adds nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestAsAlice(room);

    vi.setSystemTime(Date.now() + TIMEOUTS.HINT_CONSENT_MS);
    room.clients[1].emit(SocketEvents.HINT_APPROVE, { requestId });
    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await vi.waitFor(() => expect(bobUi.rejected).toHaveLength(1));

    expect(bobUi.rejected[0]).toEqual({
      event: SocketEvents.HINT_APPROVE,
      reason: "The hint request expired.",
    });
    expect(aliceUi.denied).toBe(1);
    expect(findStoredHint).not.toHaveBeenCalled();
    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
  });

  it("a new request gets its own consent window after the last one was denied", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestAsAlice(room);

    await vi.advanceTimersByTimeAsync(10_000);
    bob.emit(SocketEvents.HINT_DENY, { requestId });
    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));
    await requestHint(bob, alice);

    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS - 5_000);
    expect(bobUi.denied).toBe(0);
    expect(aliceUi.pending).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(bobUi.denied).toBe(1));
    expect(aliceUi.denied).toBe(1);
    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
  });
});

describe("hint consent timers and store failures", () => {
  function countingStore(inner: RoomStore) {
    let updates = 0;
    const store: RoomStore = {
      ...inner,
      update: (code, mutate) => {
        updates += 1;
        return inner.update(code, mutate);
      },
    };
    return { store, updates: () => updates };
  }

  it("clears the consent timer when the room is destroyed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Wired like the runtime: a removal cancels the room's deadlines.
    const events = withRoomDestroyEvents(wrapStoreForPurity(new MemoryRoomStore()));
    const { store, updates } = countingStore(events.store);
    const room = await openRoom({
      store,
      userNames: ["Alice", "Bob"],
      deps: { onRoomDestroy: events.onRoomDestroy },
    });
    await requestAsAlice(room);
    const updatesBefore = updates();

    await store.destroy(room.roomCode);
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS * 2);

    expect(updates()).toBe(updatesBefore);
    expect(room.uis[0].denied).toBe(0);
  });

  it("answers the requester when the store rejects the request", async () => {
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const room = await openRoom({ store: failing.store, userNames: ["Alice", "Bob"] });
    const [aliceUi] = room.uis;

    failing.failNextUpdates(1);
    room.clients[0].emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(aliceUi.errors[0]).toBe("Failed to retrieve hint. Please try again.");
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });

  it("answers the approver when the store rejects the approval, then times out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const room = await openRoom({ store: failing.store, userNames: ["Alice", "Bob"] });
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestAsAlice(room);

    failing.failNextUpdates(1);
    room.clients[1].emit(SocketEvents.HINT_APPROVE, { requestId });
    await vi.waitFor(() => expect(bobUi.errors).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));

    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });

  it("retries a timeout that the store rejected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const room = await openRoom({ store: failing.store, userNames: ["Alice", "Bob"] });
    const [aliceUi] = room.uis;
    await requestAsAlice(room);

    failing.failNextUpdates(1);
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await settle(50);
    expect(aliceUi.denied).toBe(0);
    expect((await room.readRoom()).pendingHintRequest).not.toBeNull();

    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });

  it("lets the timeout clear a request when the store rejects the disconnect", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const room = await openRoom({ store: failing.store, userNames: ["Alice", "Bob"] });
    const [, bobUi] = room.uis;
    await requestAsAlice(room);

    // The room's disconnect write and the hint request's both go through the store now.
    failing.failNextUpdates(2);
    room.clients[0].disconnect();
    await settle(50);
    expect(failing.rejectedUpdates()).toBe(2);
    expect((await room.readRoom()).pendingHintRequest).not.toBeNull();

    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await vi.waitFor(() => expect(bobUi.pending).toBe(false));
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });

  it("keeps a user's cooldown when it comes back on a new socket", async () => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: wrapStoreForPurity(new MemoryRoomStore()),
      userNames: ["Alice"],
      deps: { findStoredHint, hintCooldownMs: 60_000 },
    });
    const [alice] = room.clients;
    const done = waitForEvent(alice, SocketEvents.HINT_DONE);
    alice.emit(SocketEvents.HINT_REQUEST);
    await done;
    alice.disconnect();

    const again = createTestClient(room.port, room.roomCode);
    room.clients.push(again);
    await waitForEvent(again, "connect");
    const rejoined = waitForEvent(again, SocketEvents.USER_JOINED);
    again.emit(SocketEvents.USER_JOIN, {
      displayName: "Alice",
      reconnectToken: room.joins[0]?.reconnectToken,
    });
    await rejoined;
    const ui = trackHintUi(again);
    again.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(ui.errors).toHaveLength(1));

    expect(ui.errors[0]).toBe("Please wait a few seconds before requesting another hint.");
    expect(findStoredHint).toHaveBeenCalledTimes(1);
  });
});

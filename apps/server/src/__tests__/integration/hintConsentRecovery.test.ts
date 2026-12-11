import type { Hint, RoomState } from "@codeshare/shared";
import { SocketEvents, TIMEOUTS } from "@codeshare/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import {
  HINT_PROBLEM_ID,
  HINT_STORE_VARIANTS,
  type HintRoom,
  type HintRoomOptions,
  isLocked,
  requestHint,
  setupHintRoom,
  withFailingUpdates,
} from "../helpers/hintTestHelper.js";
import { createCapturingLogger } from "../helpers/logCaptureHelper.js";
import { withRoomDestroyEvents } from "../helpers/roomDestroyEvents.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: { findByProblemAndLanguage: vi.fn().mockResolvedValue(null) },
  problemRepository: { findById: vi.fn(), findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

const logger = createLogger("silent");
const PENDING_MESSAGE = "A hint request is already pending.";
const COOLDOWN_MESSAGE = "Please wait a few seconds before requesting another hint.";
// Longer than each of the scheduler's first retry delays.
const RETRY_STEP_MS = 5_000;
const FAILED_TIMEOUT_ATTEMPTS = 3;

function storedHint(text: string): Hint {
  return { id: "h1", problemId: HINT_PROBLEM_ID, hintText: text, orderIndex: 1 };
}

function settle(ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let active: HintRoom | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await active?.cleanup();
  active = undefined;
});

async function openRoom(
  options: Omit<HintRoomOptions, "logger"> & Partial<Pick<HintRoomOptions, "logger">>,
): Promise<HintRoom> {
  active = await setupHintRoom({ logger, ...options });
  return active;
}

describe.each(HINT_STORE_VARIANTS)("hint consent recovery ($name)", ({ makeStore }) => {
  it("2 concurrent requests from 1 user with a real cooldown deliver 1 hint", async () => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice"],
      deps: { findStoredHint, hintCooldownMs: 60_000 },
    });
    const [alice] = room.clients;
    const [aliceUi] = room.uis;

    alice.emit(SocketEvents.HINT_REQUEST);
    alice.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(aliceUi.done.length + aliceUi.errors.length).toBe(2));
    await settle();

    expect(aliceUi.done).toHaveLength(1);
    expect(aliceUi.errors).toEqual([COOLDOWN_MESSAGE]);
    expect(findStoredHint).toHaveBeenCalledTimes(1);
    expect((await room.readRoom()).hintsUsed).toBe(1);
  });

  it("a request rejected for its cooldown while another is pending brings the prompt back", async () => {
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { hintCooldownMs: 60_000 },
    });
    const [alice, bob] = room.clients;
    const [, bobUi] = room.uis;
    const requestId = await requestHint(alice, bob);

    bob.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(bobUi.errors).toHaveLength(1));
    bob.emit(SocketEvents.HINT_REQUEST);
    await vi.waitFor(() => expect(bobUi.errors).toHaveLength(2));
    await settle();

    expect(bobUi.errors).toEqual([PENDING_MESSAGE, COOLDOWN_MESSAGE]);
    expect(bobUi.pending).toBe(true);
    expect(bobUi.requestId).toBe(requestId);
  });

  it("a late deny for an earlier request doesn't deny the next one", async () => {
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;
    const firstId = await requestHint(alice, bob);
    bob.emit(SocketEvents.HINT_DENY, { requestId: firstId });
    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));
    const secondId = await requestHint(alice, bob);
    const aliceSyncs = vi.fn();
    alice.on(SocketEvents.ROOM_SYNC, aliceSyncs);

    const bobSync = waitForEvent<RoomState>(bob, SocketEvents.ROOM_SYNC);
    bob.emit(SocketEvents.HINT_DENY, { requestId: firstId });
    const current = await bobSync;
    await settle();

    expect(current.pendingHintRequest?.requestId).toBe(secondId);
    expect(aliceUi.denied).toBe(1);
    expect(aliceSyncs).not.toHaveBeenCalled();
    expect(bobUi.pending && bobUi.requestId === secondId).toBe(true);
    expect((await room.readRoom()).pendingHintRequest?.requestId).toBe(secondId);

    const done = waitForEvent(alice, SocketEvents.HINT_DONE);
    bob.emit(SocketEvents.HINT_APPROVE, { requestId: secondId });
    await done;
    expect(findStoredHint).toHaveBeenCalledTimes(1);
  });

  it("rejects an answer without a valid request id and keeps the request", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;
    const requestId = await requestHint(alice, bob);

    bob.emit(SocketEvents.HINT_APPROVE);
    bob.emit(SocketEvents.HINT_DENY, { requestId: "not-a-uuid" });
    await vi.waitFor(() => expect(bobUi.rejected).toHaveLength(2));
    await settle();

    expect(bobUi.rejected).toEqual(
      expect.arrayContaining([
        { event: SocketEvents.HINT_APPROVE, reason: "Invalid payload." },
        { event: SocketEvents.HINT_DENY, reason: "Invalid payload." },
      ]),
    );
    expect(aliceUi.denied).toBe(0);
    expect((await room.readRoom()).pendingHintRequest?.requestId).toBe(requestId);
  });

  it("a request after a lost timer's expiry goes through, and the old requester is told once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const deadlines = new MemoryDeadlineScheduler({ logger });
    const room = await openRoom({
      store: makeStore(),
      userNames: ["Alice", "Bob"],
      deps: { deadlines },
    });
    const [alice, bob] = room.clients;
    const [aliceUi, bobUi] = room.uis;
    const firstId = await requestHint(alice, bob);
    // Stands in for a deadline that was lost.
    await deadlines.cancel({
      kind: "hint_consent_timeout",
      roomCode: room.roomCode,
      subject: firstId,
    });

    vi.setSystemTime(Date.now() + TIMEOUTS.HINT_CONSENT_MS);
    const secondId = await requestHint(bob, alice);

    expect(secondId).not.toBe(firstId);
    expect(aliceUi.denied).toBe(1);
    expect(aliceUi.pending && aliceUi.requestId === secondId).toBe(true);
    expect(bobUi.errors).toEqual([]);

    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await vi.waitFor(() => expect(bobUi.denied).toBe(1));
    expect(aliceUi.denied).toBe(1);
    expect(isLocked(aliceUi) || isLocked(bobUi)).toBe(false);
  });
});

describe("hint consent timeout retries", () => {
  it("retries a timeout the store rejected until it lands, then denies once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const logs = createCapturingLogger();
    const failing = withFailingUpdates(wrapStoreForPurity(new MemoryRoomStore()));
    const room = await openRoom({
      store: failing.store,
      logger: logs.logger,
      userNames: ["Alice", "Bob"],
    });
    const [aliceUi] = room.uis;
    await requestHint(room.clients[0], room.clients[1]);

    failing.failNextUpdates(FAILED_TIMEOUT_ATTEMPTS);
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    for (let step = 0; step < FAILED_TIMEOUT_ATTEMPTS; step += 1) {
      await vi.advanceTimersByTimeAsync(RETRY_STEP_MS);
    }

    await vi.waitFor(() => expect(aliceUi.denied).toBe(1));
    expect(failing.rejectedUpdates()).toBe(FAILED_TIMEOUT_ATTEMPTS);
    expect(logs.byEvent("deadline_handler_failed")).toHaveLength(FAILED_TIMEOUT_ATTEMPTS);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
    expect(isLocked(aliceUi)).toBe(false);
  });

  it("doesn't re-arm a failed timeout when the room was destroyed meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Wired like the runtime: a removal cancels the room's deadlines.
    const events = withRoomDestroyEvents(wrapStoreForPurity(new MemoryRoomStore()));
    const inner = events.store;
    const held: Array<() => void> = [];
    let isHolding = false;
    let updates = 0;
    const store: RoomStore = {
      ...inner,
      update: (code, mutate) => {
        updates += 1;
        if (!isHolding) return inner.update(code, mutate);
        isHolding = false;
        return new Promise((_resolve, reject) => {
          held.push(() => reject(new Error("room store unavailable")));
        });
      },
    };
    const room = await openRoom({
      store,
      userNames: ["Alice", "Bob"],
      deps: { onRoomDestroy: events.onRoomDestroy },
    });
    await requestHint(room.clients[0], room.clients[1]);

    isHolding = true;
    await vi.advanceTimersByTimeAsync(TIMEOUTS.HINT_CONSENT_MS);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await store.destroy(room.roomCode);
    held[0]?.();
    const updatesAfterDestroy = updates;
    await vi.advanceTimersByTimeAsync(RETRY_STEP_MS * 3);

    expect(updates).toBe(updatesAfterDestroy);
  });
});

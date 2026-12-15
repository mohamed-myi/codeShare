import type { Hint } from "@codeshare/shared";
import { roomLeaveAckSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import {
  HINT_PROBLEM_ID,
  HINT_STORE_VARIANTS,
  type HintRoom,
  type HintRoomOptions,
  isLocked,
  requestHint,
  setupHintRoom,
} from "../helpers/hintTestHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";

// AC-H2h: a pending hint request from or to the person who presses Leave room is cleared at
// the leave, while the leaver's socket is still open.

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
const ACK_TIMEOUT_MS = 2_000;
const LEFT_BEFORE_ANSWER = "The other participant left before answering. Request the hint again.";

function storedHint(text: string): Hint {
  return { id: "h1", problemId: HINT_PROBLEM_ID, hintText: text, orderIndex: 1 };
}

function settle(ms = 150): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let active: HintRoom | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  mockFindProblemById.mockReset();
  await active?.cleanup();
  active = undefined;
});

async function openRoom(options: Omit<HintRoomOptions, "logger">): Promise<HintRoom> {
  active = await setupHintRoom({ logger, ...options });
  return active;
}

function leave(client: ClientSocket): Promise<unknown> {
  return client.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
}

describe.each(HINT_STORE_VARIANTS)("Leave room clears a pending hint ($name)", ({ makeStore }) => {
  it("clears the request when the approver leaves, tells the requester, and lets them ask again", async () => {
    const store = makeStore();
    const findStoredHint = vi.fn(async () => storedHint("Use a hash map"));
    const room = await openRoom({
      store,
      userNames: ["Alice", "Bob"],
      deps: { findStoredHint },
    });
    const [alice, bob] = room.clients;
    const [aliceUi] = room.uis;
    await requestHint(alice, bob);

    const writes = vi.spyOn(store, "update");
    expect(roomLeaveAckSchema.parse(await leave(bob))).toEqual({ ok: true });
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));

    expect(writes).toHaveBeenCalledTimes(1); // No window for a new join between removal and cancellation.
    expect(bob.connected).toBe(true);
    expect(aliceUi.errors).toEqual([LEFT_BEFORE_ANSWER]);
    expect(isLocked(aliceUi)).toBe(false);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();

    const done = waitForEvent(alice, SocketEvents.HINT_DONE);
    alice.emit(SocketEvents.HINT_REQUEST);
    await done;
    expect((await room.readRoom()).hintsUsed).toBe(1);
  });

  it("clears the request when the requester leaves, and unlocks the approver with no error", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    const [, bobUi] = room.uis;
    await requestHint(alice, bob);
    expect(bobUi.pending).toBe(true);

    expect(roomLeaveAckSchema.parse(await leave(alice))).toEqual({ ok: true });
    await vi.waitFor(() => expect(bobUi.pending).toBe(false));
    await settle();

    expect(alice.connected).toBe(true);
    expect(bobUi.errors).toEqual([]);
    expect(isLocked(bobUi)).toBe(false);
    expect((await room.readRoom()).pendingHintRequest).toBeNull();
  });

  it("sends the requester the notice once, also after the leaver's socket closes", async () => {
    const room = await openRoom({ store: makeStore(), userNames: ["Alice", "Bob"] });
    const [alice, bob] = room.clients;
    const [aliceUi] = room.uis;
    await requestHint(alice, bob);

    await leave(bob);
    await vi.waitFor(() => expect(aliceUi.errors).toHaveLength(1));
    bob.disconnect();
    await settle();

    expect(aliceUi.errors).toEqual([LEFT_BEFORE_ANSWER]);
  });
});

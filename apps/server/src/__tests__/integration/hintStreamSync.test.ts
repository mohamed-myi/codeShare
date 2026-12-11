import type { Hint, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import {
  HINT_STORE_VARIANTS,
  type HintRoom,
  type HintUi,
  hintTestProblem,
  isLocked,
  requestHint,
  setupHintRoom,
  trackHintUi,
} from "../helpers/hintTestHelper.js";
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

let active: HintRoom | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  mockFindProblemById.mockReset();
  await active?.cleanup();
  active = undefined;
});

/** Yields 1 chunk, then waits for `release` before the last one. */
function pausedStream() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* stream(): AsyncGenerator<string> {
    yield "Think ";
    await gate;
    yield "about complements.";
  }
  return { stream, release };
}

/** Bob asks, Alice approves, and Bob drops after the first chunk. */
async function dropBobMidStream(room: HintRoom): Promise<void> {
  const [alice, bob] = room.clients;
  const [, bobUi] = room.uis;
  const requestId = await requestHint(bob, alice);
  alice.emit(SocketEvents.HINT_APPROVE, { requestId });
  await vi.waitFor(() => expect(bobUi.streaming).toBe(true));
  bob.disconnect();
}

/** Bob comes back on a new socket. His client keeps the state it had before the drop. */
async function rejoinBob(room: HintRoom): Promise<{ sync: RoomState; ui: HintUi }> {
  const again = createTestClient(room.port, room.roomCode);
  room.clients.push(again);
  await waitForEvent(again, "connect");
  const ui = trackHintUi(again);
  ui.streaming = room.uis[1]?.streaming ?? false;
  const sync = waitForEvent<RoomState>(again, SocketEvents.ROOM_SYNC);
  again.emit(SocketEvents.USER_JOIN, {
    displayName: "Bob",
    reconnectToken: room.joins[1]?.reconnectToken,
  });
  return { sync: await sync, ui };
}

describe.each(HINT_STORE_VARIANTS)("hint stream state on rejoin ($name)", ({ makeStore }) => {
  async function openStreamingRoom(stream: () => AsyncGenerator<string>): Promise<HintRoom> {
    mockFindProblemById.mockResolvedValue(hintTestProblem);
    active = await setupHintRoom({
      store: makeStore(),
      logger,
      userNames: ["Alice", "Bob"],
      deps: {
        findStoredHint: vi.fn(async (): Promise<Hint | null> => null),
        groqClient: { streamCompletion: vi.fn(stream) },
        enableLLMHintFallback: true,
      },
    });
    return active;
  }

  it("unlocks a user who dropped during the chunks and missed HINT_DONE", async () => {
    const paused = pausedStream();
    const room = await openStreamingRoom(paused.stream);
    await dropBobMidStream(room);

    paused.release();
    await vi.waitFor(() => expect(room.uis[0]?.done).toHaveLength(1));
    const { sync, ui } = await rejoinBob(room);

    expect(sync.hintStreamActive).toBe(false);
    expect(isLocked(ui)).toBe(false);
  });

  it("keeps a user who comes back while the stream runs locked until HINT_DONE", async () => {
    const paused = pausedStream();
    const room = await openStreamingRoom(paused.stream);
    await dropBobMidStream(room);

    const { sync, ui } = await rejoinBob(room);
    expect(sync.hintStreamActive).toBe(true);
    expect(ui.streaming).toBe(true);

    paused.release();
    await vi.waitFor(() => expect(ui.done).toHaveLength(1));
    expect(isLocked(ui)).toBe(false);
  });
});

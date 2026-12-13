import type { Hint, HintDonePayload, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import {
  HINT_PROBLEM_ID,
  HINT_STORE_VARIANTS,
  type HintRoom,
  hintTestProblem,
  OTHER_PROBLEM_ID,
  requestHint,
  setupHintRoom,
} from "../helpers/hintTestHelper.js";
import { createTestClient, waitForEvent } from "../helpers/socketTestHelper.js";

// Acceptance tests for longrun live-test-fixes task d03-hint-history.
// AC-M3a: every room state carries `hintTexts`, the text of each hint delivered for the
// current problem, in delivery order. A switch or a new pick empties it.
// AC-M3b (server side): a reload, a reconnect or a late join gets the delivered hint texts.
// AC-XD3b: the `hint:chunk` texts of 1 AI hint add up to at most `MAX_LLM_HINT_CHARS`.
// R-1, R-22: the hint texts are set on the server and sent in room state.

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

const STORED_HINTS = ["Use a hash map.", "Store each complement as you go."];

function storedHintAt(hintsUsed: number): Hint | null {
  const text = STORED_HINTS[hintsUsed];
  if (text === undefined) return null;
  return {
    id: `h${hintsUsed + 1}`,
    problemId: HINT_PROBLEM_ID,
    hintText: text,
    orderIndex: hintsUsed + 1,
  };
}

let active: HintRoom | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  mockFindProblemById.mockReset();
  await active?.cleanup();
  active = undefined;
});

/** Alice asks, Bob approves, and both wait for the hint. Returns Alice's `hint:done`. */
async function deliverHint(room: HintRoom): Promise<HintDonePayload> {
  const [alice, bob] = room.clients;
  const done = waitForEvent<HintDonePayload>(alice, SocketEvents.HINT_DONE);
  const bobDone = waitForEvent<HintDonePayload>(bob, SocketEvents.HINT_DONE);
  const requestId = await requestHint(alice, bob);
  bob.emit(SocketEvents.HINT_APPROVE, { requestId });
  const payload = await done;
  await bobDone;
  return payload;
}

/** Bob comes back on a new socket with his reconnect token, as on a reload. */
async function rejoinBob(room: HintRoom): Promise<RoomState> {
  room.clients[1]?.disconnect();
  const again: ClientSocket = createTestClient(room.port, room.roomCode);
  room.clients.push(again);
  await waitForEvent(again, "connect");
  const sync = waitForEvent<RoomState>(again, SocketEvents.ROOM_SYNC);
  again.emit(SocketEvents.USER_JOIN, {
    displayName: "Bob",
    reconnectToken: room.joins[1]?.reconnectToken,
  });
  return sync;
}

describe.each(HINT_STORE_VARIANTS)("hint texts in room state ($name)", ({ makeStore }) => {
  async function openStoredHintRoom(): Promise<HintRoom> {
    mockFindProblemById.mockResolvedValue(hintTestProblem);
    active = await setupHintRoom({
      store: makeStore(),
      logger,
      userNames: ["Alice", "Bob"],
      deps: {
        findStoredHint: vi.fn(async (_problemId: string, hintsUsed: number) =>
          storedHintAt(hintsUsed),
        ),
      },
    });
    return active;
  }

  it("sends an empty hintTexts list before any hint is delivered (AC-M3a)", async () => {
    const room = await openStoredHintRoom();
    const sync = await rejoinBob(room);

    expect(sync.hintTexts).toEqual([]);
  });

  it("carries the delivered hint texts in later broadcast room states (AC-M3a)", async () => {
    const room = await openStoredHintRoom();
    await deliverHint(room);
    const [alice, bob] = room.clients;
    // The next request's commit sends room state to the whole room.
    const pendingSync = waitForEvent<RoomState>(bob, SocketEvents.ROOM_SYNC, {
      accept: (sync) => sync.pendingHintRequest !== null,
    });

    await requestHint(alice, bob);

    expect((await pendingSync).hintTexts).toEqual([STORED_HINTS[0]]);
  });

  it("gives a reload every delivered hint text in delivery order (AC-M3a, AC-M3b, R-22)", async () => {
    const room = await openStoredHintRoom();
    await deliverHint(room);
    await deliverHint(room);

    const sync = await rejoinBob(room);

    expect(sync.hintsUsed).toBe(2);
    expect(sync.hintLimit).toBe(2);
    expect(sync.hintTexts).toEqual(STORED_HINTS);
  });

  it("gives the delivered AI hint text, as sent in hint:done, to a reload (AC-M3a)", async () => {
    mockFindProblemById.mockResolvedValue(hintTestProblem);
    async function* stream(): AsyncGenerator<string> {
      yield "Think about ";
      yield "complements.";
    }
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
    const done = await deliverHint(active);

    const sync = await rejoinBob(active);

    expect(sync.hintTexts).toEqual([done.fullHint]);
  });

  it("empties hintTexts after a problem switch (AC-M3a)", async () => {
    const room = await openStoredHintRoom();
    await deliverHint(room);
    await room.editRoom((stored) => stored.switchProblem(OTHER_PROBLEM_ID, 2));

    const sync = await rejoinBob(room);

    expect(sync.problemId).toBe(OTHER_PROBLEM_ID);
    expect(sync.hintsUsed).toBe(0);
    expect(sync.hintTexts).toEqual([]);
  });
});

describe("AI hint chunks stay within the maximum hint length (AC-XD3b)", () => {
  const MAX_CHARS = 40;

  async function streamedChunks(chunks: string[]): Promise<{ texts: string[] }> {
    mockFindProblemById.mockResolvedValue(hintTestProblem);
    async function* stream(): AsyncGenerator<string> {
      for (const chunk of chunks) yield chunk;
    }
    active = await setupHintRoom({
      store: new MemoryRoomStore(),
      logger,
      userNames: ["Alice", "Bob"],
      deps: {
        findStoredHint: vi.fn(async (): Promise<Hint | null> => null),
        groqClient: { streamCompletion: vi.fn(stream) },
        enableLLMHintFallback: true,
        maxLLMHintChars: MAX_CHARS,
      },
    });
    const texts: string[] = [];
    active.clients[1]?.on(SocketEvents.HINT_CHUNK, (payload: { text: string }) => {
      texts.push(payload.text);
    });
    const [alice, bob] = active.clients;
    const finished = Promise.race([
      waitForEvent(alice, SocketEvents.HINT_DONE),
      waitForEvent(alice, SocketEvents.HINT_ERROR),
    ]);
    const requestId = await requestHint(alice, bob);
    bob.emit(SocketEvents.HINT_APPROVE, { requestId });
    await finished;
    // Chunks that the server sent before its final event have arrived by now.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { texts };
  }

  it("cuts the chunk that crosses the maximum and sends none after it", async () => {
    // 4 chunks of 15 characters: the third crosses 40.
    const chunk = "Think of pairs ";
    const { texts } = await streamedChunks([chunk, chunk, chunk, chunk]);

    const total = texts.join("").length;
    expect(total).toBeLessThanOrEqual(MAX_CHARS);
    // What was sent is the start of what the model streamed.
    expect(chunk.repeat(4).startsWith(texts.join(""))).toBe(true);
    // Chunks within the maximum go out unchanged.
    expect(texts.slice(0, 2)).toEqual([chunk, chunk]);
  });

  it("never sends more than the maximum, even for 1 long chunk", async () => {
    const { texts } = await streamedChunks(["x".repeat(MAX_CHARS + 25)]);

    expect(texts.join("").length).toBeLessThanOrEqual(MAX_CHARS);
  });
});

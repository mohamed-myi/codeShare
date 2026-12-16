import type { Problem, RoomState, UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// d02-solution-reveal-state: AC-M4a, AC-M4c, AC-L52b and AC-XD7, with R-1 (the reveal is stored
// on the server and sent in room state), R-2, R-4, R-5 (every reveal gets a result or an error)
// and R-21 (the text leaves only in solution:revealed and in a join's problem:loaded).

const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const SECOND_ID = "00000000-0000-4000-8000-000000000002";
const NO_SOLUTION_ID = "00000000-0000-4000-8000-000000000003";

const FIRST_SECRET = "Use a hash map of complements. SECRET-FIRST-4d1e";
const SECOND_SECRET = "Sort, then walk 2 pointers inward. SECRET-SECOND-88b0";

function problemRow(id: string, slug: string, solution: string | null): Problem {
  return {
    id,
    slug,
    title: `Problem ${slug}`,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: `Description of ${slug}`,
    constraints: [],
    solution,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

const ROWS = new Map<string, Problem>([
  [FIRST_ID, problemRow(FIRST_ID, "first", FIRST_SECRET)],
  [SECOND_ID, problemRow(SECOND_ID, "second", SECOND_SECRET)],
  [NO_SOLUTION_ID, problemRow(NO_SOLUTION_ID, "no-solution", null)],
]);

const mockFindProblemById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn((problemId: string) =>
      Promise.resolve({
        id: `bp-${problemId}`,
        problemId,
        language: "python",
        template: "def solve(n):\n    pass",
        methodName: "solve",
        parameterNames: ["n"],
      }),
    ),
  },
  problemRepository: {
    findById: mockFindProblemById,
    findAll: vi.fn().mockResolvedValue([]),
  },
  hintRepository: {
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
}));

const logger = createLogger("silent");

interface Recorded {
  event: string;
  args: unknown[];
}

interface Rejection {
  event: string;
  reason: string;
}

interface Revealed {
  solution: string;
  problemId: string;
  stateVersion: number;
}

type SyncWithShown = RoomState & { isSolutionShown?: unknown };

function encoded(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

function eventsCarrying(recorded: Recorded[], text: string): string[] {
  return recorded
    .filter(({ args }) => {
      const json = JSON.stringify(args);
      return json.includes(encoded(text)) || json.includes(text);
    })
    .map(({ event }) => event);
}

function countOf(recorded: Recorded[], event: string): number {
  return recorded.filter((entry) => entry.event === event).length;
}

function problemIdOf(payload: unknown): unknown {
  return (payload as { problem?: { id?: unknown } }).problem?.id;
}

function settle(ms = 200): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("the shown solution is stored per problem (AC-M4a, AC-M4c, AC-L52b, AC-XD7)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const docs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockFindProblemById.mockReset();
    mockFindProblemById.mockImplementation((id: string) => Promise.resolve(ROWS.get(id) ?? null));
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    for (const [, doc] of docs) doc.destroy();
    docs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup() {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "interview");
    docs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => docs.get(code)),
      roomStore: store,
    });
    return { server, room };
  }

  /** A socket that records every event it receives from the start. */
  async function connect(port: number, room: RoomHandle) {
    const recorded: Recorded[] = [];
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    client.onAny((event: string, ...args: unknown[]) => {
      recorded.push({ event, args });
    });
    await waitForEvent(client, "connect");
    return { client, recorded };
  }

  /** Joins and returns the join's own user:joined, room:sync and (when a problem is set) load. */
  async function join(
    port: number,
    room: RoomHandle,
    displayName: string,
    options: { reconnectToken?: string; expectLoad?: boolean } = {},
  ) {
    const { client, recorded } = await connect(port, room);
    const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED, {
      accept: (payload) => Boolean(payload.reconnectToken),
    });
    const sync = waitForEvent<SyncWithShown>(client, SocketEvents.ROOM_SYNC);
    const loaded = options.expectLoad
      ? waitForEvent<Record<string, unknown>>(client, SocketEvents.PROBLEM_LOADED)
      : Promise.resolve(undefined);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken: options.reconnectToken });
    return {
      client,
      recorded,
      joined: await joined,
      sync: await sync,
      loaded: await loaded,
    };
  }

  /** A pick sends room state only in some cases, so this waits for the loads alone. */
  async function pick(picker: ClientSocket, others: ClientSocket[], problemId: string) {
    const isLoad = (payload: unknown) => problemIdOf(payload) === problemId;
    const loads = [picker, ...others].map((client) =>
      waitForEvent<Record<string, unknown>>(client, SocketEvents.PROBLEM_LOADED, {
        accept: isLoad,
      }),
    );
    picker.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    return { loads: await Promise.all(loads) };
  }

  async function reveal(interviewer: ClientSocket, others: ClientSocket[]) {
    const all = [interviewer, ...others].map((client) =>
      waitForEvent<Revealed>(client, SocketEvents.SOLUTION_REVEALED),
    );
    interviewer.emit(SocketEvents.SOLUTION_REVEAL);
    return Promise.all(all);
  }

  async function rejectionOf(client: ClientSocket): Promise<Rejection> {
    const rejected = waitForEvent<Rejection>(client, SocketEvents.EVENT_REJECTED, {
      accept: (payload) => payload.event === SocketEvents.SOLUTION_REVEAL,
    });
    client.emit(SocketEvents.SOLUTION_REVEAL);
    return rejected;
  }

  /** An interviewer and a candidate in an interview room with FIRST_ID picked. */
  async function pickedRoom() {
    const { server, room } = await setup();
    const interviewer = await join(server.port, room, "Interviewer");
    const candidate = await join(server.port, room, "Candidate");
    expect(interviewer.joined.role).toBe("interviewer");
    expect(candidate.joined.role).toBe("candidate");
    const picked = await pick(interviewer.client, [candidate.client], FIRST_ID);
    return { server, room, interviewer, candidate, picked };
  }

  describe("AC-M4a: the first reveal", () => {
    it("says isSolutionShown false in room state after a pick, before any reveal", async () => {
      const { room } = await pickedRoom();

      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it("sends solution:revealed with the text to each person exactly once, and records it", async () => {
      const { interviewer, candidate, room } = await pickedRoom();

      const [toInterviewer, toCandidate] = await reveal(interviewer.client, [candidate.client]);
      await settle();

      expect(toInterviewer.solution).toBe(FIRST_SECRET);
      expect(toCandidate.solution).toBe(FIRST_SECRET);
      expect(toCandidate.problemId).toBe(FIRST_ID);
      expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(1);
      expect(countOf(candidate.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(1);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: true });
    });

    it("stores the reveal as a commit and sends that commit's version", async () => {
      const { interviewer, candidate, room } = await pickedRoom();
      const before = (await room.read()).version;

      const [toInterviewer] = await reveal(interviewer.client, [candidate.client]);
      const after = await room.read();

      expect(after.version).toBeGreaterThan(before);
      expect(toInterviewer.stateVersion).toBe(after.version);
      expect(after.toSyncPayload()).toMatchObject({ isSolutionShown: true });
    });

    it("gives a reloading candidate isSolutionShown true and the text in the join's load", async () => {
      const { server, room, interviewer, candidate } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);

      candidate.client.disconnect();
      const rejoined = await join(server.port, room, "Candidate", {
        reconnectToken: candidate.joined.reconnectToken,
        expectLoad: true,
      });

      expect(rejoined.joined.role).toBe("candidate");
      expect(rejoined.sync.isSolutionShown).toBe(true);
      expect(rejoined.loaded?.solution).toBe(FIRST_SECRET);
      // The text sits only at the top level, never in the public problem object.
      expect(rejoined.loaded?.problem).not.toHaveProperty("solution");
    });

    it("gives a reloading interviewer isSolutionShown true and the text in the join's load", async () => {
      const { server, room, interviewer, candidate } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);

      interviewer.client.disconnect();
      const rejoined = await join(server.port, room, "Interviewer", {
        reconnectToken: interviewer.joined.reconnectToken,
        expectLoad: true,
      });

      expect(rejoined.joined.role).toBe("interviewer");
      expect(rejoined.sync.isSolutionShown).toBe(true);
      expect(rejoined.loaded?.solution).toBe(FIRST_SECRET);
    });

    it("gives a person who takes the free seat later the shown solution on their join", async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");
      await pick(interviewer.client, [], FIRST_ID);
      await reveal(interviewer.client, []);

      const late = await join(server.port, room, "Candidate", { expectLoad: true });

      expect(late.joined.role).toBe("candidate");
      expect(late.sync.isSolutionShown).toBe(true);
      expect(late.loaded?.solution).toBe(FIRST_SECRET);
      // The join's own data makes no reveal event (R-13, R-22).
      expect(countOf(late.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
    });

    it("sends exactly 1 room broadcast when 2 reveals for the same problem race", async () => {
      const { interviewer, candidate } = await pickedRoom();
      const candidateGot = waitForEvent<Revealed>(candidate.client, SocketEvents.SOLUTION_REVEALED);

      interviewer.client.emit(SocketEvents.SOLUTION_REVEAL);
      interviewer.client.emit(SocketEvents.SOLUTION_REVEAL);
      await candidateGot;
      await vi.waitFor(() =>
        expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(2),
      );
      await settle();

      // 1 broadcast to the room, 1 answer to the requester only (R-5).
      expect(countOf(candidate.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(1);
      expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(2);
      expect(countOf(interviewer.recorded, SocketEvents.EVENT_REJECTED)).toBe(0);
    });
  });

  describe("AC-L52b: a second reveal for the problem already shown", () => {
    it("answers the requester only with the text, and sends the others nothing", async () => {
      const { interviewer, candidate, room } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);
      await settle();
      const versionAfterFirst = (await room.read()).version;
      const candidateBefore = candidate.recorded.length;

      const again = waitForEvent<Revealed>(interviewer.client, SocketEvents.SOLUTION_REVEALED);
      interviewer.client.emit(SocketEvents.SOLUTION_REVEAL);
      const answer = await again;
      await settle();

      expect(answer.solution).toBe(FIRST_SECRET);
      expect(answer.problemId).toBe(FIRST_ID);
      expect(candidate.recorded.slice(candidateBefore)).toEqual([]);
      // Nothing changed, so nothing was committed.
      expect((await room.read()).version).toBe(versionAfterFirst);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: true });
    });
  });

  describe("AC-M4c: a switch or a new pick hides the solution", () => {
    it("sends isSolutionShown false and no text on a switch to another problem", async () => {
      const { interviewer, candidate, room } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);
      const mark = candidate.recorded.length;

      const switched = await pick(interviewer.client, [candidate.client], SECOND_ID);

      for (const load of switched.loads) expect(load).not.toHaveProperty("solution");
      expect(eventsCarrying(candidate.recorded.slice(mark), SECOND_SECRET)).toEqual([]);
      expect(eventsCarrying(interviewer.recorded, SECOND_SECRET)).toEqual([]);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it("keeps the new problem's text out of a reload's load until it is shown", async () => {
      const { server, room, interviewer, candidate } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);
      await pick(interviewer.client, [candidate.client], SECOND_ID);

      candidate.client.disconnect();
      const rejoined = await join(server.port, room, "Candidate", {
        reconnectToken: candidate.joined.reconnectToken,
        expectLoad: true,
      });

      expect(rejoined.sync.isSolutionShown).toBe(false);
      expect(rejoined.loaded).not.toHaveProperty("solution");
      expect(eventsCarrying(rejoined.recorded, SECOND_SECRET)).toEqual([]);
      expect(eventsCarrying(rejoined.recorded, FIRST_SECRET)).toEqual([]);
    });

    it("hides the solution again after a switch back to the problem that was shown", async () => {
      const { server, room, interviewer, candidate } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);
      await pick(interviewer.client, [candidate.client], SECOND_ID);

      await pick(interviewer.client, [candidate.client], FIRST_ID);

      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
      candidate.client.disconnect();
      const rejoined = await join(server.port, room, "Candidate", {
        reconnectToken: candidate.joined.reconnectToken,
        expectLoad: true,
      });
      expect(rejoined.sync.isSolutionShown).toBe(false);
      expect(rejoined.loaded).not.toHaveProperty("solution");
      expect(eventsCarrying(rejoined.recorded, FIRST_SECRET)).toEqual([]);
    });

    it("broadcasts the new problem's text when the interviewer shows it, and records it", async () => {
      const { interviewer, candidate, room } = await pickedRoom();
      await reveal(interviewer.client, [candidate.client]);
      await pick(interviewer.client, [candidate.client], SECOND_ID);

      const [toInterviewer, toCandidate] = await reveal(interviewer.client, [candidate.client]);

      expect(toInterviewer.solution).toBe(SECOND_SECRET);
      expect(toCandidate.solution).toBe(SECOND_SECRET);
      expect(toCandidate.problemId).toBe(SECOND_ID);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: true });
    });
  });

  describe("AC-XD7: a refused reveal answers with event:rejected and never hint:error", () => {
    it('refuses with "Select a problem first." when no problem is picked', async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");

      const refusal = await rejectionOf(interviewer.client);
      await settle();

      expect(refusal.reason).toBe("Select a problem first.");
      expect(countOf(interviewer.recorded, SocketEvents.HINT_ERROR)).toBe(0);
    });

    it('refuses with "No solution available for this problem." for a problem without one', async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");
      await pick(interviewer.client, [], NO_SOLUTION_ID);

      const refusal = await rejectionOf(interviewer.client);
      await settle();

      expect(refusal.reason).toBe("No solution available for this problem.");
      expect(countOf(interviewer.recorded, SocketEvents.HINT_ERROR)).toBe(0);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it('refuses with "Problem not found." when the problem is gone', async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");
      await pick(interviewer.client, [], FIRST_ID);
      mockFindProblemById.mockResolvedValue(null);

      const refusal = await rejectionOf(interviewer.client);
      await settle();

      expect(refusal.reason).toBe("Problem not found.");
      expect(countOf(interviewer.recorded, SocketEvents.HINT_ERROR)).toBe(0);
      expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
    });

    it('refuses with "Failed to reveal solution. Please try again." when the lookup fails', async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");
      await pick(interviewer.client, [], FIRST_ID);
      mockFindProblemById.mockRejectedValue(new Error("database down"));

      const refusal = await rejectionOf(interviewer.client);
      await settle();

      expect(refusal.reason).toBe("Failed to reveal solution. Please try again.");
      expect(JSON.stringify(refusal)).not.toContain("database down");
      expect(countOf(interviewer.recorded, SocketEvents.HINT_ERROR)).toBe(0);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it('refuses with "The problem changed. Show the solution again." and stores nothing', async () => {
      const { server, room } = await setup();
      const interviewer = await join(server.port, room, "Interviewer");
      await pick(interviewer.client, [], FIRST_ID);
      let finishLookup: (problem: Problem) => void = () => {};
      mockFindProblemById.mockReturnValueOnce(
        new Promise<Problem>((resolve) => {
          finishLookup = resolve;
        }),
      );
      const rejected = waitForEvent<Rejection>(interviewer.client, SocketEvents.EVENT_REJECTED, {
        accept: (payload) => payload.event === SocketEvents.SOLUTION_REVEAL,
      });
      const callsBefore = mockFindProblemById.mock.calls.length;

      interviewer.client.emit(SocketEvents.SOLUTION_REVEAL);
      await vi.waitFor(() =>
        expect(mockFindProblemById.mock.calls.length).toBeGreaterThan(callsBefore),
      );
      await room.edit((draft) => {
        draft.switchProblem(SECOND_ID, 1);
      });
      const firstRow = ROWS.get(FIRST_ID);
      if (!firstRow) throw new Error("fixture missing");
      finishLookup(firstRow);
      const refusal = await rejected;
      await settle();

      expect(refusal.reason).toBe("The problem changed. Show the solution again.");
      expect(countOf(interviewer.recorded, SocketEvents.HINT_ERROR)).toBe(0);
      expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it('refuses in a Collaboration room with "Solutions can only be revealed in interview mode."', async () => {
      const store = wrapStoreForPurity(new MemoryRoomStore());
      const room = await createRoomHandle(store, "collaboration");
      docs.set(room.roomCode, new Y.Doc());
      const server = await createTestServer();
      cleanup = server.cleanup;
      setupSocketIO(server.io, logger, {
        roomDocs: roomDocsFrom((code) => docs.get(code)),
        roomStore: store,
      });
      const alice = await join(server.port, room, "Alice");
      await pick(alice.client, [], FIRST_ID);

      const refusal = await rejectionOf(alice.client);
      await settle();

      expect(refusal.reason).toBe("Solutions can only be revealed in interview mode.");
      expect(countOf(alice.recorded, SocketEvents.HINT_ERROR)).toBe(0);
      expect(countOf(alice.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });

    it("refuses a candidate's reveal on the server and stores nothing (R-4)", async () => {
      const { interviewer, candidate, room } = await pickedRoom();

      const rejected = waitForEvent<Rejection>(candidate.client, SocketEvents.EVENT_REJECTED, {
        accept: (payload) => payload.event === SocketEvents.SOLUTION_REVEAL,
      });
      candidate.client.emit(SocketEvents.SOLUTION_REVEAL);
      await rejected;
      await settle();

      expect(countOf(candidate.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
      expect(countOf(interviewer.recorded, SocketEvents.SOLUTION_REVEALED)).toBe(0);
      expect((await room.read()).toSyncPayload()).toMatchObject({ isSolutionShown: false });
    });
  });
});

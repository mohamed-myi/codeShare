import type { Problem, RoomMode, UserJoinedPayload } from "@codeshare/shared";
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

// d01-solution-privacy: AC-XD1a, AC-XD1b, AC-XD1c with R-2 and R-21. The repository is mocked
// below the problem service, so these tests hold whatever shape the service takes.

const WITH_SOLUTION_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_SOLUTION_ID = "00000000-0000-4000-8000-000000000002";
const EMPTY_SOLUTION_ID = "00000000-0000-4000-8000-000000000003";
const IMPORTED_ID = "00000000-0000-4000-8000-000000000009";
const IMPORT_URL = "https://leetcode.com/problems/imported-problem/";

const SECRET = 'Use a hash map: SECRET-ALPHA-7f3c "store complements" as you go.';
const OTHER_SECRET = "Sort, then walk 2 pointers inward. SECRET-BRAVO-91ad";

function problemRow(id: string, slug: string, solution: string | null): Problem {
  return {
    id,
    slug,
    title: `Problem ${slug}`,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: `Description of ${slug}`,
    constraints: ["1 <= n <= 10"],
    solution,
    timeLimitMs: 5000,
    source: id === IMPORTED_ID ? "user_submitted" : "curated",
    sourceUrl: id === IMPORTED_ID ? IMPORT_URL : null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

const ROWS = new Map<string, Problem>([
  [WITH_SOLUTION_ID, problemRow(WITH_SOLUTION_ID, "with-solution", SECRET)],
  [OTHER_SOLUTION_ID, problemRow(OTHER_SOLUTION_ID, "other-solution", OTHER_SECRET)],
  [EMPTY_SOLUTION_ID, problemRow(EMPTY_SOLUTION_ID, "empty-solution", "")],
  [IMPORTED_ID, problemRow(IMPORTED_ID, "imported-problem", null)],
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

/** JSON-encoded, as the text would appear inside a frame. */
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

function problemOf(payload: unknown): Record<string, unknown> {
  expect(payload).toBeTypeOf("object");
  const problem = (payload as { problem?: unknown }).problem;
  expect(problem).toBeTypeOf("object");
  return problem as Record<string, unknown>;
}

function expectPublicProblem(payload: unknown, hasSolution: boolean): void {
  const problem = problemOf(payload);
  expect(problem).not.toHaveProperty("solution");
  expect(problem.hasSolution).toBe(hasSolution);
}

describe("solution privacy on problem loads (AC-XD1a, AC-XD1b, AC-XD1c, R-21)", () => {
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

  async function setup(mode: RoomMode) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, mode);
    docs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => docs.get(code)),
      roomStore: store,
      importProblem: (url: string) => Promise.resolve({ id: IMPORTED_ID, sourceUrl: url }),
    });
    return { server, room };
  }

  /** Connects a socket that records every event it receives from the start. */
  async function connect(port: number, room: RoomHandle, recorded: Recorded[]) {
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    client.onAny((event: string, ...args: unknown[]) => {
      recorded.push({ event, args });
    });
    await waitForEvent(client, "connect");
    return client;
  }

  async function join(client: ClientSocket, displayName: string, reconnectToken?: string) {
    const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED, {
      accept: (payload) => Boolean(payload.reconnectToken),
    });
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    return joined;
  }

  async function pick(picker: ClientSocket, others: ClientSocket[], problemId: string) {
    const isLoad = (payload: unknown) => problemOf(payload).id === problemId;
    const loads = [picker, ...others].map((client) =>
      waitForEvent<unknown>(client, SocketEvents.PROBLEM_LOADED, { accept: isLoad }),
    );
    picker.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    return Promise.all(loads);
  }

  /** A join's load: the event that arrives on a fresh socket after the join. */
  async function joinAndLoad(
    port: number,
    room: RoomHandle,
    recorded: Recorded[],
    displayName: string,
    reconnectToken?: string,
  ) {
    const client = await connect(port, room, recorded);
    const loaded = waitForEvent<unknown>(client, SocketEvents.PROBLEM_LOADED);
    const joined = await join(client, displayName, reconnectToken);
    return { client, joined, loaded: await loaded };
  }

  it("sends hasSolution and no solution on an interview pick to both people", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    await join(interviewer, "Interviewer");
    const candidate = await connect(server.port, room, recorded);
    await join(candidate, "Candidate");

    const [toInterviewer, toCandidate] = await pick(interviewer, [candidate], WITH_SOLUTION_ID);

    expectPublicProblem(toInterviewer, true);
    expectPublicProblem(toCandidate, true);
    // A pick never carries the text at the top level either.
    expect(toInterviewer).not.toHaveProperty("solution");
    expect(toCandidate).not.toHaveProperty("solution");
    expect(eventsCarrying(recorded, SECRET)).toEqual([]);
  });

  it("keeps the solution out of a switch to another problem", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    await join(interviewer, "Interviewer");
    const candidate = await connect(server.port, room, recorded);
    await join(candidate, "Candidate");

    await pick(interviewer, [candidate], WITH_SOLUTION_ID);
    const [toInterviewer, toCandidate] = await pick(interviewer, [candidate], OTHER_SOLUTION_ID);

    expectPublicProblem(toInterviewer, true);
    expectPublicProblem(toCandidate, true);
    expect(eventsCarrying(recorded, SECRET)).toEqual([]);
    expect(eventsCarrying(recorded, OTHER_SECRET)).toEqual([]);
  });

  it("reports hasSolution false for an empty stored solution, with no solution key", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    await join(interviewer, "Interviewer");

    const [loaded] = await pick(interviewer, [], EMPTY_SOLUTION_ID);

    expectPublicProblem(loaded, false);
  });

  it("reports hasSolution false on an import's load, with no solution key", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    await join(interviewer, "Interviewer");
    const candidate = await connect(server.port, room, recorded);
    await join(candidate, "Candidate");

    const isImported = (payload: unknown) => problemOf(payload).id === IMPORTED_ID;
    const loads = [interviewer, candidate].map((client) =>
      waitForEvent<unknown>(client, SocketEvents.PROBLEM_LOADED, { accept: isImported }),
    );
    interviewer.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: IMPORT_URL });
    const [toInterviewer, toCandidate] = await Promise.all(loads);

    expectPublicProblem(toInterviewer, false);
    expectPublicProblem(toCandidate, false);
  });

  it("keeps the solution out of the load a late join gets in an interview room", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    await join(interviewer, "Interviewer");
    await pick(interviewer, [], WITH_SOLUTION_ID);

    const { joined, loaded } = await joinAndLoad(server.port, room, recorded, "Candidate");

    expect(joined.role).toBe("candidate");
    expectPublicProblem(loaded, true);
    // Not shown yet, so the join's load carries no top-level solution (AC-M4a).
    expect(loaded).not.toHaveProperty("solution");
    expect(eventsCarrying(recorded, SECRET)).toEqual([]);
  });

  it("keeps the solution out of the load a reconnect gets", async () => {
    const { server, room } = await setup("interview");
    const recorded: Recorded[] = [];
    const interviewer = await connect(server.port, room, recorded);
    const first = await join(interviewer, "Interviewer");
    const candidate = await connect(server.port, room, recorded);
    await join(candidate, "Candidate");
    await pick(interviewer, [candidate], WITH_SOLUTION_ID);

    interviewer.disconnect();
    const { joined, loaded } = await joinAndLoad(
      server.port,
      room,
      recorded,
      "Interviewer",
      first.reconnectToken,
    );

    expect(joined.role).toBe("interviewer");
    expectPublicProblem(loaded, true);
    expect(loaded).not.toHaveProperty("solution");
    expect(eventsCarrying(recorded, SECRET)).toEqual([]);
  });

  it("never sends the text in a Collaboration room: pick, join and a refused reveal (AC-XD1c)", async () => {
    const { server, room } = await setup("collaboration");
    const recorded: Recorded[] = [];
    const alice = await connect(server.port, room, recorded);
    await join(alice, "Alice");

    const [picked] = await pick(alice, [], WITH_SOLUTION_ID);
    const { client: bob, loaded } = await joinAndLoad(server.port, room, recorded, "Bob");

    const rejected = waitForEvent<{ event: string; message?: string; reason?: string }>(
      bob,
      SocketEvents.EVENT_REJECTED,
      { accept: (payload) => payload.event === SocketEvents.SOLUTION_REVEAL },
    );
    bob.emit(SocketEvents.SOLUTION_REVEAL);
    const refusal = await rejected;

    expect(JSON.stringify(refusal)).toContain("Solutions can only be revealed in interview mode.");
    expectPublicProblem(picked, true);
    expectPublicProblem(loaded, true);
    expect(loaded).not.toHaveProperty("solution");
    expect(recorded.map(({ event }) => event)).not.toContain(SocketEvents.SOLUTION_REVEALED);
    expect(eventsCarrying(recorded, SECRET)).toEqual([]);
  });
});

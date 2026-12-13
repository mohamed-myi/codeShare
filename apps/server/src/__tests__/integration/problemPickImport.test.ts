import type { ProblemDetail, ProblemLoadedPayload, UserJoinedPayload } from "@codeshare/shared";
import { problemLoadedPickSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const IMPORTED_ID = "00000000-0000-4000-8000-000000000009";
const IMPORT_URL = "https://leetcode.com/problems/two-sum/";

const IMPORTED: ProblemDetail = {
  id: IMPORTED_ID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Two Sum description",
  constraints: [],
  solution: null,
  timeLimitMs: 5000,
  source: "user_submitted",
  sourceUrl: IMPORT_URL,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  visibleTestCases: [],
  boilerplate: {
    id: "bp-two-sum",
    problemId: IMPORTED_ID,
    language: "python",
    template: "def two_sum():\n    pass",
    methodName: "two_sum",
    parameterNames: [],
  },
};

const mockGetById = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({
  problemService: { getById: mockGetById },
}));

const logger = createLogger("silent");

describe("problem loaded after an import: who picked", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const docs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    mockGetById.mockReset();
    mockGetById.mockImplementation((id: string) =>
      Promise.resolve(id === IMPORTED_ID ? IMPORTED : null),
    );
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    for (const [, doc] of docs) doc.destroy();
    docs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  it("names the importer even when they reconnected on a new socket during the scrape", async () => {
    let finishScrape: () => void = () => {};
    const scrapeGate = new Promise<void>((resolve) => {
      finishScrape = resolve;
    });
    const scrapeStarted = vi.fn();
    const importProblem = vi.fn(async () => {
      scrapeStarted();
      await scrapeGate;
      return { id: IMPORTED_ID, sourceUrl: IMPORT_URL };
    });

    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");
    docs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => docs.get(code)),
      roomStore: store,
      importProblem,
    });

    const connect = async () => {
      const client = createTestClient(server.port, room.roomCode);
      clients.push(client);
      await waitForEvent(client, "connect");
      return client;
    };
    const join = async (client: ClientSocket, displayName: string, reconnectToken?: string) => {
      const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED, {
        accept: (payload) => Boolean(payload.reconnectToken),
      });
      client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
      return joined;
    };

    const alex = await connect();
    const blair = await connect();
    const alexJoined = await join(alex, "Alex");
    await join(blair, "Blair");

    alex.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: IMPORT_URL });
    await vi.waitFor(() => expect(scrapeStarted).toHaveBeenCalled());
    alex.disconnect();
    const alexBack = await connect();
    await join(alexBack, "Alex", alexJoined.reconnectToken);

    const loaded = waitForEvent<ProblemLoadedPayload>(blair, SocketEvents.PROBLEM_LOADED);
    finishScrape();
    const payload = await loaded;

    expect(problemLoadedPickSchema.parse(payload)).toMatchObject({
      pickedBy: "Alex",
      isSwitch: false,
    });
  });
});

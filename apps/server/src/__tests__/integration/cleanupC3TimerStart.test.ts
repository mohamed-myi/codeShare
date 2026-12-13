import type { ProblemDetail, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomDocs } from "../../ws/roomDocs.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const TWO_SUM_ID = "00000000-0000-4000-8000-000000000001";
const NEWER_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";

const detail: ProblemDetail = {
  id: TWO_SUM_ID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "...",
  constraints: [],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  visibleTestCases: [],
  boilerplate: null,
};

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: vi.fn(async (id: string) => (id === TWO_SUM_ID ? detail : null)),
    list: vi.fn().mockResolvedValue([]),
  },
}));

const logger = createLogger("silent");

describe("c3 entry 5: the timer start reaches open clients", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(async () => {
    await globalCounters.reset();
    metricsRegistry.reset();
  });

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  it("sends a sync with the start when the first pick's reset fails and the mark sends nothing", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "interview");
    // The reset fails, and a newer switch lands meanwhile, so the mark sends no sync.
    const roomDocs: RoomDocs = {
      loadDoc: async () => new Y.Doc(),
      retainDoc: async () => ({ doc: new Y.Doc(), release: () => undefined }),
      replaceText: async () => {
        await room.edit((draft) => {
          draft.problemId = NEWER_PROBLEM_ID;
        });
        throw new Error("doc store down");
      },
    };
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store, roomDocs });
    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const joined = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Ivy" });
    expect((await joined).interviewStartedAt ?? null).toBeNull();

    const started = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC, {
      accept: (state: RoomState) => typeof state.interviewStartedAt === "string",
    });
    client.emit(SocketEvents.PROBLEM_SELECT, { problemId: TWO_SUM_ID });

    expect(typeof (await started).interviewStartedAt).toBe("string");
  });
});

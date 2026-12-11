import { Writable } from "node:stream";
import type {
  ImportStatusPayload,
  ProblemDetail,
  ProblemLoadedPayload,
  RoomState,
} from "@codeshare/shared";
import { ROOM_LIMITS, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { Room } from "../../models/Room.js";
import { DocUnavailableError } from "../../ws/roomDocs.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const VALID_UUID = "00000000-0000-4000-8000-000000000001";
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000099";

const mockProblemDetail: ProblemDetail = {
  id: VALID_UUID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Given an array of integers...",
  constraints: ["2 <= nums.length <= 10^4"],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  visibleTestCases: [
    {
      id: "tc-1",
      problemId: VALID_UUID,
      input: { nums: [2, 7, 11, 15], target: 9 },
      expectedOutput: [0, 1],
      isVisible: true,
      orderIndex: 0,
    },
  ],
  boilerplate: {
    id: "bp-1",
    problemId: VALID_UUID,
    language: "python",
    template: "def twoSum(nums, target):\n    pass",
    methodName: "twoSum",
    parameterNames: ["nums", "target"],
  },
};

const mockGetById = vi.hoisted(() => vi.fn());
const mockImportFromUrl = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: mockGetById,
  },
}));

vi.mock("../../services/ScraperService.js", () => ({
  scraperService: {
    importFromUrl: mockImportFromUrl,
  },
}));

function createMemoryStream(chunks: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
}

function parseLogEntries(chunks: string[]): Array<Record<string, unknown>> {
  return chunks
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((entry) => JSON.parse(entry) as Record<string, unknown>);
}

let logger = createLogger("silent");
let logChunks: string[] = [];

describe("Problem handler", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  function getDoc(roomCode: string): Y.Doc | undefined {
    return yjsDocs.get(roomCode);
  }

  beforeEach(async () => {
    logChunks = [];
    logger = createLogger("info", {
      environment: "test",
      stream: createMemoryStream(logChunks),
      enablePretty: false,
      enableFileLogging: false,
    });
    await globalCounters.reset();
    mockGetById.mockReset();
    mockImportFromUrl.mockReset();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  async function setup() {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");

    const doc = new Y.Doc();
    yjsDocs.set(room.roomCode, doc);

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom(getDoc),
      roomStore: store,
    });

    return { server, room, doc, store };
  }

  async function setupWithRateLimits(rateLimits: {
    importsPerHour?: number;
    joinAttemptsPerHour?: number;
    wsConnectionsPerMinute?: number;
  }) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");

    const doc = new Y.Doc();
    yjsDocs.set(room.roomCode, doc);

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom(getDoc),
      rateLimits,
      roomStore: store,
    });

    return { server, room, doc };
  }

  async function setupWithOptions(options: Parameters<typeof setupSocketIO>[2]) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");

    const doc = new Y.Doc();
    yjsDocs.set(room.roomCode, doc);

    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom(getDoc),
      roomStore: store,
      ...options,
    });

    return { server, room, doc };
  }

  function connectClient(port: number, roomCode: string): ClientSocket {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    return client;
  }

  async function joinUser(client: ClientSocket, displayName: string) {
    const userJoinedPromise = waitForEvent(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await userJoinedPromise;
  }

  /** Joins and waits for the join's own room sync, so later syncs belong to the test. */
  async function joinAndSync(client: ClientSocket, displayName: string) {
    const synced = waitForEvent(client, SocketEvents.ROOM_SYNC);
    await joinUser(client, displayName);
    await synced;
  }

  // --- Valid problem selection ---

  describe("valid problem selection", () => {
    it("both clients receive problem:loaded with correct payload", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      const bob = connectClient(server.port, room.roomCode);
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);

      await joinUser(alice, "Alice");
      const alicePeerJoin = waitForEvent(alice, SocketEvents.USER_JOINED);
      await joinUser(bob, "Bob");
      // Consume Alice's broadcast about Bob
      await alicePeerJoin;

      const aliceLoadedPromise = waitForEvent<ProblemLoadedPayload>(
        alice,
        SocketEvents.PROBLEM_LOADED,
      );
      const bobLoadedPromise = waitForEvent<ProblemLoadedPayload>(bob, SocketEvents.PROBLEM_LOADED);

      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });

      const [alicePayload, bobPayload] = await Promise.all([aliceLoadedPromise, bobLoadedPromise]);

      expect(alicePayload.problem.id).toBe(VALID_UUID);
      expect(alicePayload.problem.title).toBe("Two Sum");
      expect(alicePayload.visibleTestCases).toHaveLength(1);
      expect(alicePayload.boilerplate).toBe("def twoSum(nums, target):\n    pass");

      expect(bobPayload.problem.id).toBe(VALID_UUID);
      expect(bobPayload.boilerplate).toBe(alicePayload.boilerplate);
    });

    it("sends problem:loaded with the store version of the switch", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const { server, room, store } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinAndSync(alice, "Alice");
      const loaded = waitForEvent<ProblemLoadedPayload>(alice, SocketEvents.PROBLEM_LOADED);

      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });

      expect((await loaded).stateVersion).toBe(2);
      expect((await store.get(room.roomCode))?.problemId).toBe(VALID_UUID);
      expect((await store.get(room.roomCode))?.version).toBe(2);
    });
  });

  // --- Unknown problem ID ---

  describe("unknown problem ID", () => {
    it("sender receives problem:error", async () => {
      mockGetById.mockResolvedValue(null);
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const errorPromise = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: UNKNOWN_UUID });

      const error = await errorPromise;
      expect(error.message).toBe("Problem not found.");
    });
  });

  // --- Invalid payload ---

  describe("invalid payload", () => {
    it("sender receives problem:error for missing problemId", async () => {
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const errorPromise2 = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
      alice.emit(SocketEvents.PROBLEM_SELECT, { wrong: "field" });

      const error = await errorPromise2;
      expect(error.message).toBe("Invalid problem selection payload.");
    });

    it("sender receives problem:error for non-uuid problemId", async () => {
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const errorPromise3 = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: "not-a-uuid" });

      const error = await errorPromise3;
      expect(error.message).toBe("Invalid problem selection payload.");
    });
  });

  // --- Yjs doc reset ---

  describe("Yjs doc reset", () => {
    it("clears existing text and inserts new boilerplate", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const { server, room, doc } = await setup();

      // Pre-populate the Yjs doc with old content
      const ytext = doc.getText("monaco");
      ytext.insert(0, "old code that should be replaced");

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const problemLoadedPromise = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await problemLoadedPromise;

      expect(ytext.toString()).toBe("def twoSum(nums, target):\n    pass");
    });

    it("clears doc when problem has no boilerplate", async () => {
      const noBpDetail: ProblemDetail = {
        ...mockProblemDetail,
        boilerplate: null,
      };
      mockGetById.mockResolvedValue(noBpDetail);
      const { server, room, doc } = await setup();

      const ytext = doc.getText("monaco");
      ytext.insert(0, "old content");

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const problemLoadedPromise2 = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await problemLoadedPromise2;

      expect(ytext.toString()).toBe("");
    });

    it("retries a failed editor reset once, then loads the problem with nothing pending", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const docs = roomDocsFrom(getDoc);
      const replaceText = vi
        .fn(docs.replaceText)
        .mockRejectedValueOnce(new DocUnavailableError("lease_unavailable"));
      const { server, room, doc } = await setupWithOptions({
        roomDocs: { ...docs, replaceText },
      });
      doc.getText("monaco").insert(0, "old code");
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const loaded = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await loaded;

      expect(replaceText).toHaveBeenCalledTimes(2);
      expect(doc.getText("monaco").toString()).toBe("def twoSum(nums, target):\n    pass");
      expect((await room.read()).isEditorResetPending).toBe(false);
    });

    it("marks the editor reset pending for the room when the editor can't be reset", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const replaceText = vi.fn().mockRejectedValue(new DocUnavailableError("lease_unavailable"));
      const { server, room, doc } = await setupWithOptions({
        roomDocs: { ...roomDocsFrom(getDoc), replaceText },
      });
      doc.getText("monaco").insert(0, "old code");
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinAndSync(alice, "Alice");
      const events: string[] = [];
      alice.onAny((event: string) => events.push(event));

      const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });

      expect((await sync).isEditorResetPending).toBe(true);
      expect(events).toEqual([SocketEvents.PROBLEM_LOADED, SocketEvents.ROOM_SYNC]);
      expect(replaceText).toHaveBeenCalledTimes(2);
      expect((await room.read()).isEditorResetPending).toBe(true);
      expect(doc.getText("monaco").toString()).toBe("old code");
    });

    it("clears a pending editor reset for the room when a later switch resets the editor", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const { server, room, doc } = await setup();
      await room.edit((stored) => {
        stored.isEditorResetPending = true;
      });
      doc.getText("monaco").insert(0, "old code");
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinAndSync(alice, "Alice");

      const loaded = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await loaded;

      expect((await sync).isEditorResetPending).toBe(false);
      expect((await room.read()).isEditorResetPending).toBe(false);
      expect(doc.getText("monaco").toString()).toBe("def twoSum(nums, target):\n    pass");
    });
  });

  // --- Room state update ---

  describe("room state update", () => {
    it("updates room problemId, hintsUsed, and customTestCases after select", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const { server, room } = await setup();

      // Set some pre-existing state that switchProblem should reset
      await room.edit((draft) => {
        draft.hintsUsed = 5;
        draft.customTestCases = [{ input: {}, expectedOutput: null }];
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const problemLoadedPromise3 = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await problemLoadedPromise3;

      expect((await room.read()).problemId).toBe(VALID_UUID);
      expect((await room.read()).hintsUsed).toBe(0);
      expect((await room.read()).hintLimit).toBe(1); // easy difficulty -> 1
      expect((await room.read()).customTestCases).toEqual([]);
    });

    it("cancels the consent timeout of the hint request the switch cleared", async () => {
      mockGetById.mockResolvedValue(mockProblemDetail);
      const deadlines = new MemoryDeadlineScheduler({ logger });
      const { server, room } = await setupWithOptions({ deadlines });
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");
      const requestId = "00000000-0000-4000-8000-0000000000aa";
      const dueAt = Date.now() + 60_000;
      await room.edit((stored) => {
        stored.pendingHintRequest = {
          requestId,
          requestedBy: stored.users[0].id,
          requestedAt: new Date().toISOString(),
          expiresAt: new Date(dueAt).toISOString(),
        };
      });
      await deadlines.schedule({
        kind: "hint_consent_timeout",
        roomCode: room.roomCode,
        subject: requestId,
        dueAt,
      });

      const loaded = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await loaded;

      expect((await room.read()).pendingHintRequest).toBeNull();
      await vi.waitFor(() => expect(deadlines.pendingCount()).toBe(0));
      await deadlines.stop();
    });
  });

  // --- Service error ---

  describe("service error", () => {
    it("sender receives problem:error when service throws", async () => {
      mockGetById.mockRejectedValue(new Error("DB connection failed"));
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const errorPromise4 = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });

      const error = await errorPromise4;
      expect(error.message).toBe("Failed to load problem. Please try again.");
    });
  });

  describe("problem import", () => {
    it("rejects import when problem import is disabled", async () => {
      const { server, room } = await setupWithOptions({
        enableProblemImport: false,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      const status = await statusPromise;

      expect(status.status).toBe("failed");
      expect(status.message).toBe("Problem import is disabled.");
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("emits import status, loads the imported problem, and updates the room", async () => {
      const importedProblem = {
        id: VALID_UUID,
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Algorithms",
        description: "Imported description",
        constraints: ["2 <= nums.length <= 10^4"],
        solution: null,
        timeLimitMs: 5000,
        source: "user_submitted" as const,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      mockImportFromUrl.mockResolvedValue(importedProblem);
      mockGetById.mockResolvedValue({
        ...mockProblemDetail,
        ...importedProblem,
      });

      const canImportSpy = vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      const reserveImportSpy = vi.spyOn(globalCounters, "reserveImport").mockResolvedValue(true);
      const { server, room, doc } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      const bob = connectClient(server.port, room.roomCode);
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);

      await joinUser(alice, "Alice");
      const alicePeerJoin = waitForEvent(alice, SocketEvents.USER_JOINED);
      await joinUser(bob, "Bob");
      await alicePeerJoin;

      const aliceStatuses: string[] = [];
      const bobStatuses: string[] = [];
      const bobVersions: Array<number | undefined> = [];
      alice.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: { status: string }) => {
        aliceStatuses.push(payload.status);
      });
      bob.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: ImportStatusPayload) => {
        bobStatuses.push(payload.status);
        bobVersions.push(payload.stateVersion);
      });
      const aliceLoaded = waitForEvent<ProblemLoadedPayload>(alice, SocketEvents.PROBLEM_LOADED);
      const bobLoaded = waitForEvent<ProblemLoadedPayload>(bob, SocketEvents.PROBLEM_LOADED);

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      expect((await aliceLoaded).problem.sourceUrl).toBe("https://leetcode.com/problems/two-sum/");
      expect((await bobLoaded).problem.source).toBe("user_submitted");

      await vi.waitFor(() => {
        expect(aliceStatuses).toEqual(["scraping", "saved"]);
        expect(bobStatuses).toEqual(["scraping", "saved"]);
      });
      // Scraping follows the slot's commit; saved follows the switch's.
      const switchVersion = (await bobLoaded).stateVersion ?? 0;
      expect(bobVersions).toEqual([switchVersion - 1, switchVersion]);

      expect(mockImportFromUrl).toHaveBeenCalledWith("https://leetcode.com/problems/two-sum/");
      expect(canImportSpy).toHaveBeenCalledOnce();
      expect(reserveImportSpy).toHaveBeenCalledOnce();
      expect((await room.read()).importsUsed).toBe(1);
      expect((await room.read()).problemId).toBe(VALID_UUID);
      expect(doc.getText("monaco").toString()).toBe("def twoSum(nums, target):\n    pass");
    });

    it("starts background testcase generation after a successful import", async () => {
      const importedProblem = {
        id: VALID_UUID,
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Algorithms",
        description: "Imported description",
        constraints: ["2 <= nums.length <= 10^4"],
        solution: null,
        timeLimitMs: 5000,
        source: "user_submitted" as const,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      const generateTestCases = vi.fn().mockResolvedValue(undefined);
      mockImportFromUrl.mockResolvedValue(importedProblem);
      mockGetById.mockResolvedValue({
        ...mockProblemDetail,
        ...importedProblem,
      });

      const { server, room } = await setupWithOptions({
        importProblem: mockImportFromUrl,
        generateTestCases,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const loaded = waitForEvent<ProblemLoadedPayload>(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      await loaded;

      await vi.waitFor(() => {
        expect(generateTestCases).toHaveBeenCalledOnce();
      });

      expect(generateTestCases).toHaveBeenCalledWith({
        problemId: VALID_UUID,
        title: "Two Sum",
        description: "Imported description",
        constraints: ["2 <= nums.length <= 10^4"],
        parameterNames: ["nums", "target"],
        methodName: "twoSum",
        visibleTestCases: [{ input: { nums: [2, 7, 11, 15], target: 9 }, expectedOutput: [0, 1] }],
      });
    });

    it("rejects import when the room import limit is exhausted", async () => {
      const { server, room } = await setup();
      await room.edit((draft) => {
        draft.importsUsed = ROOM_LIMITS.MAX_IMPORTS;
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise2 = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      const status = await statusPromise2;

      expect(status.status).toBe("failed");
      expect(status.message).toContain("Session import limit reached");
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("sends the slot check's version when the slot mutator rejects the import", async () => {
      const { server, room } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");
      // A run starts after the snapshot checks pass, so only the slot mutator sees it.
      vi.spyOn(globalCounters, "canImport").mockImplementation(async () => {
        await room.edit((draft) => {
          draft.startExecution();
        });
        return true;
      });
      const statusPromise = waitForEvent<{
        status: string;
        message?: string;
        stateVersion?: number;
      }>(alice, SocketEvents.PROBLEM_IMPORT_STATUS);

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      const status = await statusPromise;
      expect(status.message).toBe("Cannot switch problems while code is running.");
      // The slot check commits even when it rejects.
      expect(status.stateVersion).toBe((await room.read()).version);
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("sends the slot release's version when the import fails before the scrape", async () => {
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      vi.spyOn(globalCounters, "reserveImport").mockRejectedValue(new Error("counter down"));
      const { server, room } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");
      const statuses: Array<{ status: string; stateVersion?: number }> = [];
      alice.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: (typeof statuses)[number]) => {
        statuses.push(payload);
      });

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      await vi.waitFor(() => expect(statuses.map((s) => s.status)).toEqual(["scraping", "failed"]));
      const saved = await room.read();
      expect(saved.importsUsed).toBe(0);
      expect(statuses[1]?.stateVersion).toBe(saved.version);
    });

    it("rejects import when the payload is invalid", async () => {
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise3 = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://example.com/problems/two-sum/",
      });

      const status = await statusPromise3;

      expect(status.status).toBe("failed");
      expect(status.message).toBe("Invalid problem import payload.");
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("rejects import when the global import limit is exhausted", async () => {
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(false);
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise4 = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      const status = await statusPromise4;

      expect(status.status).toBe("failed");
      expect(status.message).toContain("Daily import limit reached");
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("rejects import when the ip import limit is exhausted", async () => {
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      const importedProblem = {
        id: VALID_UUID,
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Algorithms",
        description: "Imported description",
        constraints: ["2 <= nums.length <= 10^4"],
        solution: null,
        timeLimitMs: 5000,
        source: "user_submitted" as const,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      mockImportFromUrl.mockResolvedValue(importedProblem);
      mockGetById.mockResolvedValue({
        ...mockProblemDetail,
        ...importedProblem,
      });
      const { server, room } = await setupWithRateLimits({ importsPerHour: 1 });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");

      await joinUser(alice, "Alice");

      const importStatuses: Array<{
        status: string;
        message?: string;
        retryAfterSeconds?: number;
      }> = [];
      alice.on(
        SocketEvents.PROBLEM_IMPORT_STATUS,
        (payload: { status: string; message?: string; retryAfterSeconds?: number }) => {
          importStatuses.push(payload);
        },
      );

      const problemLoadedPromise4 = waitForEvent(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      await problemLoadedPromise4;
      await vi.waitFor(() => {
        expect(importStatuses.map((payload) => payload.status)).toContain("saved");
      });

      const failedStatusPromise = waitForEvent<{
        status: string;
        message?: string;
        retryAfterSeconds?: number;
      }>(alice, SocketEvents.PROBLEM_IMPORT_STATUS);

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      const status = await failedStatusPromise;

      expect(status.status).toBe("failed");
      expect(status.message).toContain("Too many import attempts");
      expect(status.retryAfterSeconds).toBeGreaterThan(0);
      expect(mockImportFromUrl).toHaveBeenCalledOnce();
    });

    it("fails the import when the import limiter fails", async () => {
      const { server, room } = await setupWithOptions({
        ipRateLimiter: {
          consume: (bucket: string) =>
            bucket === "problem-import"
              ? Promise.reject(new Error("redis unavailable"))
              : Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
        },
      });
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      const status = await statusPromise;

      expect(status).toEqual({
        status: "failed",
        message: "Problem import is unavailable right now. Try again shortly.",
      });
      expect(mockImportFromUrl).not.toHaveBeenCalled();
    });

    it("fails the import when the daily import check fails", async () => {
      vi.spyOn(globalCounters, "canImport").mockRejectedValue(new Error("redis unavailable"));
      const { server, room } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statusPromise = waitForEvent<{ status: string; message?: string }>(
        alice,
        SocketEvents.PROBLEM_IMPORT_STATUS,
      );
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      const status = await statusPromise;
      await new Promise((resolve) => logger.flush(resolve));

      expect(status).toEqual({
        status: "failed",
        message: "Problem import is unavailable right now. Try again shortly.",
      });
      expect(mockImportFromUrl).not.toHaveBeenCalled();
      expect(parseLogEntries(logChunks)).toContainEqual(
        expect.objectContaining({ event: "daily_limit_check_failed", counter: "imports" }),
      );
    });

    it("broadcasts failed status when the imported problem cannot be reloaded", async () => {
      const importedProblem = {
        id: VALID_UUID,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
      };
      mockImportFromUrl.mockResolvedValue(importedProblem);
      mockGetById.mockResolvedValue(null);
      const recordImportSpy = vi.spyOn(globalCounters, "recordImport");
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      const bob = connectClient(server.port, room.roomCode);
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);

      await joinUser(alice, "Alice");
      const alicePeerJoin = waitForEvent(alice, SocketEvents.USER_JOINED);
      await joinUser(bob, "Bob");
      await alicePeerJoin;

      const aliceStatuses: Array<{ status: string; message?: string }> = [];
      const bobStatuses: Array<{ status: string; message?: string }> = [];
      alice.on(
        SocketEvents.PROBLEM_IMPORT_STATUS,
        (payload: { status: string; message?: string }) => {
          aliceStatuses.push(payload);
        },
      );
      bob.on(
        SocketEvents.PROBLEM_IMPORT_STATUS,
        (payload: { status: string; message?: string }) => {
          bobStatuses.push(payload);
        },
      );

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      await vi.waitFor(() => {
        expect(aliceStatuses.map((payload) => payload.status)).toEqual(["scraping", "failed"]);
        expect(bobStatuses.map((payload) => payload.status)).toEqual(["scraping", "failed"]);
      });

      expect(aliceStatuses[1]?.message).toBe("Imported problem could not be loaded.");
      expect(bobStatuses[1]?.message).toBe("Imported problem could not be loaded.");
      // The scrape ran, so the room import slot stays used.
      expect((await room.read()).importsUsed).toBe(1);
      expect(recordImportSpy).not.toHaveBeenCalled();
    });

    it("broadcasts failed status to the whole room after a scraping error", async () => {
      mockImportFromUrl.mockRejectedValue(new Error("LeetCode import failed"));
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      const bob = connectClient(server.port, room.roomCode);
      await Promise.all([waitForEvent(alice, "connect"), waitForEvent(bob, "connect")]);

      await joinUser(alice, "Alice");
      const alicePeerJoin = waitForEvent(alice, SocketEvents.USER_JOINED);
      await joinUser(bob, "Bob");
      await alicePeerJoin;

      const aliceStatuses: string[] = [];
      const bobStatuses: string[] = [];
      alice.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: { status: string }) => {
        aliceStatuses.push(payload.status);
      });
      bob.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: { status: string }) => {
        bobStatuses.push(payload.status);
      });

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      await vi.waitFor(() => {
        expect(aliceStatuses).toEqual(["scraping", "failed"]);
        expect(bobStatuses).toEqual(["scraping", "failed"]);
      });
    });

    it("logs dependency metadata when imported problem scraping fails", async () => {
      const dependencyError = Object.assign(new Error("LeetCode import failed"), {
        dependency: "leetcode",
        operation: "import_problem",
        errorType: "http_error",
        statusCode: 429,
        isTimeout: false,
      });
      mockImportFromUrl.mockRejectedValue(dependencyError);
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      const { server, room } = await setup();

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statuses: string[] = [];
      alice.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: { status: string }) => {
        statuses.push(payload.status);
      });

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });

      await vi.waitFor(() => {
        expect(statuses).toEqual(["scraping", "failed"]);
      });
      await new Promise((resolve) => logger.flush(resolve));
      const importFailure = parseLogEntries(logChunks).find(
        (entry) => entry.event === "problem_import_failed",
      );

      expect(importFailure).toBeDefined();
      expect(importFailure).toMatchObject({
        dependency: "leetcode",
        operation: "import_problem",
        error_type: "http_error",
        status_code: 429,
        is_timeout: false,
      });
    });

    it("keeps the successful import flow intact when background testcase generation fails", async () => {
      const importedProblem = {
        id: VALID_UUID,
        slug: "two-sum",
        title: "Two Sum",
        difficulty: "easy" as const,
        category: "Algorithms",
        description: "Imported description",
        constraints: ["2 <= nums.length <= 10^4"],
        solution: null,
        timeLimitMs: 5000,
        source: "user_submitted" as const,
        sourceUrl: "https://leetcode.com/problems/two-sum/",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      const generationError = new Error("Generation failed");
      const generateTestCases = vi.fn().mockRejectedValue(generationError);
      mockImportFromUrl.mockResolvedValue(importedProblem);
      mockGetById.mockResolvedValue({
        ...mockProblemDetail,
        ...importedProblem,
      });

      const { server, room } = await setupWithOptions({
        importProblem: mockImportFromUrl,
        generateTestCases,
      });

      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      const statuses: string[] = [];
      alice.on(SocketEvents.PROBLEM_IMPORT_STATUS, (payload: { status: string }) => {
        statuses.push(payload.status);
      });

      const loaded = waitForEvent<ProblemLoadedPayload>(alice, SocketEvents.PROBLEM_LOADED);
      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      await loaded;

      await vi.waitFor(async () => {
        expect(statuses).toEqual(["scraping", "saved"]);
        await new Promise((resolve) => logger.flush(resolve));
        expect(
          parseLogEntries(logChunks).find((entry) => entry.event === "test_case_generation_failed"),
        ).toBeDefined();
      });

      expect((await room.read()).importsUsed).toBe(1);
      expect((await room.read()).problemId).toBe(VALID_UUID);
    });
  });

  describe("switch blocked by a hint that started during the lookup", () => {
    const BLOCKED_MESSAGE = "Cannot switch problems while a hint is being delivered.";
    const CURRENT_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";

    const hintStart = (room: Room) => ({
      problemId: CURRENT_PROBLEM_ID,
      hintIndex: room.hintsUsed,
      llmCallLimit: 15,
      claim: "claim-1",
    });

    function claimHintStream(room: RoomHandle): Promise<string> {
      return room.edit((draft) => {
        draft.switchProblem(CURRENT_PROBLEM_ID, 2);
        const start = draft.startHintStream(hintStart(draft));
        if (!start.ok) throw new Error(`hint stream blocked: ${start.reason}`);
        return start.claim;
      });
    }

    it("rejects a select with problem:error and keeps the hint claim", async () => {
      let releaseLookup!: () => void;
      mockGetById.mockReturnValue(
        new Promise((resolve) => {
          releaseLookup = () => resolve(mockProblemDetail);
        }),
      );
      const { server, room } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");

      alice.emit(SocketEvents.PROBLEM_SELECT, { problemId: VALID_UUID });
      await vi.waitFor(() => expect(mockGetById).toHaveBeenCalled());
      const claim = await claimHintStream(room);
      const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
      releaseLookup();

      expect((await error).message).toBe(BLOCKED_MESSAGE);
      expect((await room.read()).problemId).toBe(CURRENT_PROBLEM_ID);
      expect((await room.read()).hintStreamClaim).toBe(claim);
      const stored = await room.read();
      expect(stored.startHintStream(hintStart(stored))).toEqual({
        ok: false,
        reason: "hint_streaming_in_progress",
      });
    });

    it("fails an import with the failed status and keeps the hint claim", async () => {
      let releaseImport!: () => void;
      mockImportFromUrl.mockReturnValue(
        new Promise((resolve) => {
          releaseImport = () =>
            resolve({ ...mockProblemDetail, source: "user_submitted", sourceUrl: null });
        }),
      );
      mockGetById.mockResolvedValue(mockProblemDetail);
      vi.spyOn(globalCounters, "canImport").mockResolvedValue(true);
      vi.spyOn(globalCounters, "reserveImport").mockResolvedValue(true);
      const { server, room } = await setup();
      const alice = connectClient(server.port, room.roomCode);
      await waitForEvent(alice, "connect");
      await joinUser(alice, "Alice");
      const statuses: Array<{ status: string; message?: string }> = [];
      alice.on(
        SocketEvents.PROBLEM_IMPORT_STATUS,
        (payload: { status: string; message?: string }) => statuses.push(payload),
      );

      alice.emit(SocketEvents.PROBLEM_IMPORT, {
        leetcodeUrl: "https://leetcode.com/problems/two-sum/",
      });
      await vi.waitFor(() => expect(mockImportFromUrl).toHaveBeenCalled());
      const claim = await claimHintStream(room);
      releaseImport();

      await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe("failed"));
      expect(statuses.at(-1)?.message).toBe(BLOCKED_MESSAGE);
      expect((await room.read()).problemId).toBe(CURRENT_PROBLEM_ID);
      // The scrape ran, so the room import slot stays used.
      expect((await room.read()).importsUsed).toBe(1);
      expect((await room.read()).hintStreamClaim).toBe(claim);
      const stored = await room.read();
      expect(stored.startHintStream(hintStart(stored))).toEqual({
        ok: false,
        reason: "hint_streaming_in_progress",
      });
    });
  });
});

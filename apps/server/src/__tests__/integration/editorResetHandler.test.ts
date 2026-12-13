import type { ProblemDetail, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { DocUnavailableError, type RoomDocs } from "../../ws/roomDocs.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";
import { deferred } from "../helpers/yjsInstanceHelper.js";

const PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";
const BOILERPLATE = "def twoSum(nums, target):\n    pass";

const problemDetail = {
  id: PROBLEM_ID,
  title: "Two Sum",
  difficulty: "easy",
  visibleTestCases: [],
  boilerplate: {
    id: "bp-1",
    problemId: PROBLEM_ID,
    language: "python",
    template: BOILERPLATE,
    methodName: "twoSum",
    parameterNames: ["nums", "target"],
  },
} as unknown as ProblemDetail;

const mockGetById = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({
  problemService: { getById: mockGetById },
}));

const logger = createLogger("silent");

interface SetupOptions {
  replaceText?: RoomDocs["replaceText"];
  ipRateLimiter?: RateLimitConsumer;
}

describe("Editor reset after a failed problem switch", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const docs = new Map<string, Y.Doc>();

  beforeEach(() => {
    mockGetById.mockReset();
    mockGetById.mockResolvedValue(problemDetail);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.disconnect();
    for (const doc of docs.values()) doc.destroy();
    docs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  /** A room on PROBLEM_ID whose editor still holds the old problem's code. */
  async function setupPendingRoom(options: SetupOptions = {}) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "collaboration");
    await room.edit((stored) => {
      stored.problemId = PROBLEM_ID;
      stored.isEditorResetPending = true;
    });
    const doc = new Y.Doc();
    doc.getText("monaco").insert(0, "old code");
    docs.set(room.roomCode, doc);
    const roomDocs = roomDocsFrom((code) => docs.get(code));
    const replaceText = vi.fn(options.replaceText ?? roomDocs.replaceText);

    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomDocs: { ...roomDocs, replaceText },
      roomStore: store,
      ipRateLimiter: options.ipRateLimiter,
    });
    return { port: server.port, room, doc, replaceText };
  }

  async function join(port: number, room: RoomHandle, displayName: string): Promise<ClientSocket> {
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    // The join sends the room's problem last, so later events belong to the test.
    const hydrated = waitForEvent(client, SocketEvents.PROBLEM_LOADED);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await hydrated;
    return client;
  }

  /** Holds the problem lookups of resets until the returned release is called. */
  function holdProblemLookups(): () => void {
    const lookup = deferred();
    mockGetById.mockClear();
    mockGetById.mockImplementation(async () => {
      await lookup.promise;
      return problemDetail;
    });
    return lookup.resolve;
  }

  it("resets the editor to the current problem and tells the room it's done", async () => {
    const { port, room, doc } = await setupPendingRoom();
    const alice = await join(port, room, "Alice");
    const bob = await join(port, room, "Bob");

    const bobSync = waitForEvent<RoomState>(bob, SocketEvents.ROOM_SYNC);
    alice.emit(SocketEvents.EDITOR_RESET);

    expect((await bobSync).isEditorResetPending).toBe(false);
    expect(doc.getText("monaco").toString()).toBe(BOILERPLATE);
    expect((await room.read()).isEditorResetPending).toBe(false);
  });

  it("rejects a reset when none is pending and leaves the editor alone", async () => {
    const { port, room, doc, replaceText } = await setupPendingRoom();
    await room.edit((stored) => {
      stored.isEditorResetPending = false;
    });
    const alice = await join(port, room, "Alice");

    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    alice.emit(SocketEvents.EDITOR_RESET);

    expect((await error).message).toMatch(/doesn't need a reset/);
    expect(replaceText).not.toHaveBeenCalled();
    expect(doc.getText("monaco").toString()).toBe("old code");
  });

  it("rejects a payload, so a client can't choose the problem", async () => {
    const { port, room, replaceText } = await setupPendingRoom();
    const alice = await join(port, room, "Alice");

    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    alice.emit(SocketEvents.EDITOR_RESET, { problemId: OTHER_PROBLEM_ID });

    expect((await error).message).toMatch(/invalid/i);
    expect(replaceText).not.toHaveBeenCalled();
  });

  it("keeps the reset pending and tells the requester when it fails again", async () => {
    const replaceText = async () => {
      throw new DocUnavailableError("lease_unavailable");
    };
    const { port, room, doc, replaceText: spy } = await setupPendingRoom({ replaceText });
    const alice = await join(port, room, "Alice");

    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    alice.emit(SocketEvents.EDITOR_RESET);

    expect((await error).message).toMatch(/couldn't be reset/);
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await room.read()).isEditorResetPending).toBe(true);
    expect(doc.getText("monaco").toString()).toBe("old code");
  });

  it("writes the starting code once when 2 users reset at the same time", async () => {
    const { port, room, doc } = await setupPendingRoom();
    const alice = await join(port, room, "Alice");
    const bob = await join(port, room, "Bob");
    const release = holdProblemLookups();

    alice.emit(SocketEvents.EDITOR_RESET);
    bob.emit(SocketEvents.EDITOR_RESET);
    await vi.waitFor(() => expect(mockGetById).toHaveBeenCalledTimes(2));
    release();

    await vi.waitFor(async () => expect((await room.read()).isEditorResetPending).toBe(false));
    await vi.waitFor(() => expect(doc.getText("monaco").toString()).toBe(BOILERPLATE));
  });

  it("marks the reset pending again when the problem switched during the reset", async () => {
    const { port, room } = await setupPendingRoom();
    const alice = await join(port, room, "Alice");
    const release = holdProblemLookups();

    const sync = waitForEvent<RoomState>(alice, SocketEvents.ROOM_SYNC);
    alice.emit(SocketEvents.EDITOR_RESET);
    await vi.waitFor(() => expect(mockGetById).toHaveBeenCalledTimes(1));
    await room.edit((stored) => stored.switchProblem(OTHER_PROBLEM_ID, 3));
    release();

    expect((await sync).isEditorResetPending).toBe(true);
    expect((await room.read()).isEditorResetPending).toBe(true);
  });

  it("rejects a reset over the per-IP limit", async () => {
    const ipRateLimiter: RateLimitConsumer = {
      consume: async (bucket: string) =>
        bucket === "editor-reset"
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 },
    };
    const { port, room, replaceText } = await setupPendingRoom({ ipRateLimiter });
    const alice = await join(port, room, "Alice");

    const error = waitForEvent<{ message: string }>(alice, SocketEvents.PROBLEM_ERROR);
    alice.emit(SocketEvents.EDITOR_RESET);

    expect((await error).message).toMatch(/Try again in 1 minute\./);
    expect(replaceText).not.toHaveBeenCalled();
    expect((await room.read()).isEditorResetPending).toBe(true);
  });
});

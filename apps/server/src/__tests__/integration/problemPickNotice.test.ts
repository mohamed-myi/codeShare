import type {
  ProblemDetail,
  ProblemLoadedPayload,
  RoomState,
  UserJoinedPayload,
} from "@codeshare/shared";
import { problemLoadedPickSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { DocUnavailableError } from "../../ws/roomDocs.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { countEvents } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const TWO_SUM_ID = "00000000-0000-4000-8000-000000000001";
const CONTAINS_DUPLICATE_ID = "00000000-0000-4000-8000-000000000002";

function problemDetail(id: string, slug: string, title: string): ProblemDetail {
  return {
    id,
    slug,
    title,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: `${title} description`,
    constraints: [],
    solution: null,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    visibleTestCases: [],
    boilerplate: {
      id: `bp-${slug}`,
      problemId: id,
      language: "python",
      template: `def ${slug.replace("-", "_")}():\n    pass`,
      methodName: slug.replace("-", "_"),
      parameterNames: [],
    },
  };
}

const DETAILS: Record<string, ProblemDetail> = {
  [TWO_SUM_ID]: problemDetail(TWO_SUM_ID, "two-sum", "Two Sum"),
  [CONTAINS_DUPLICATE_ID]: problemDetail(
    CONTAINS_DUPLICATE_ID,
    "contains-duplicate",
    "Contains Duplicate",
  ),
};

const mockGetById = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: mockGetById,
  },
}));

const logger = createLogger("silent");

/** The pick fields of a problem-loaded payload, as the client would read them. */
function pickOf(payload: ProblemLoadedPayload): Record<string, unknown> {
  const raw = payload as unknown as Record<string, unknown>;
  return { pickedBy: raw.pickedBy, isSwitch: raw.isSwitch, isEditorReset: raw.isEditorReset };
}

describe("problem loaded: who picked and whether it was a switch", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  function getDoc(roomCode: string): Y.Doc | undefined {
    return yjsDocs.get(roomCode);
  }

  beforeEach(async () => {
    await globalCounters.reset();
    mockGetById.mockReset();
    mockGetById.mockImplementation((id: string) => Promise.resolve(DETAILS[id] ?? null));
  });

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(options: Partial<Parameters<typeof setupSocketIO>[2]> = {}) {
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

  async function connect(port: number, roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  /** Joins and waits for the join's own room sync, so later events belong to the test. */
  async function join(
    client: ClientSocket,
    displayName: string,
    reconnectToken?: string,
  ): Promise<UserJoinedPayload> {
    const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED, {
      accept: (payload) => Boolean(payload.reconnectToken),
    });
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const payload = await joined;
    await synced;
    return payload;
  }

  async function pairInRoom() {
    const ctx = await setup();
    const alex = await connect(ctx.server.port, ctx.room.roomCode);
    const blair = await connect(ctx.server.port, ctx.room.roomCode);
    const alexJoined = await join(alex, "Alex");
    const peerJoined = waitForEvent(alex, SocketEvents.USER_JOINED);
    await join(blair, "Blair");
    await peerJoined;
    return { ...ctx, alex, blair, alexJoined };
  }

  async function pick(picker: ClientSocket, others: ClientSocket[], problemId: string) {
    const loaded = [picker, ...others].map((client) =>
      waitForEvent<ProblemLoadedPayload>(client, SocketEvents.PROBLEM_LOADED),
    );
    picker.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    return Promise.all(loaded);
  }

  it("sends every person the picker's name on the first pick, as a pick and not a switch", async () => {
    const { alex, blair } = await pairInRoom();

    const payloads = await pick(alex, [blair], TWO_SUM_ID);

    for (const payload of payloads) {
      expect(payload.problem.title).toBe("Two Sum");
      expect(pickOf(payload)).toEqual({ pickedBy: "Alex", isSwitch: false, isEditorReset: true });
      expect(problemLoadedPickSchema.safeParse(pickOf(payload)).success).toBe(true);
    }
  });

  it("marks a later pick as a switch, with the switcher's name", async () => {
    const { alex, blair } = await pairInRoom();
    await pick(alex, [blair], TWO_SUM_ID);

    const payloads = await pick(blair, [alex], CONTAINS_DUPLICATE_ID);

    for (const payload of payloads) {
      expect(payload.problem.title).toBe("Contains Duplicate");
      expect(pickOf(payload)).toEqual({ pickedBy: "Blair", isSwitch: true, isEditorReset: true });
    }
  });

  it("takes the picker's name from the room, not from the request", async () => {
    const { alex, blair } = await pairInRoom();
    const loaded = waitForEvent<ProblemLoadedPayload>(blair, SocketEvents.PROBLEM_LOADED);

    alex.emit(SocketEvents.PROBLEM_SELECT, { problemId: TWO_SUM_ID, pickedBy: "Mallory" });

    expect(pickOf(await loaded).pickedBy).toBe("Alex");
  });

  it("says the editor wasn't reset when the reset failed", async () => {
    const replaceText = vi.fn().mockRejectedValue(new DocUnavailableError("lease_unavailable"));
    const { server, room } = await setup({ roomDocs: { ...roomDocsFrom(getDoc), replaceText } });
    const alex = await connect(server.port, room.roomCode);
    await join(alex, "Alex");
    await room.edit((stored) => {
      stored.problemId = TWO_SUM_ID;
    });

    const [payload] = await pick(alex, [], CONTAINS_DUPLICATE_ID);

    expect(pickOf(payload as ProblemLoadedPayload)).toEqual({
      pickedBy: "Alex",
      isSwitch: true,
      isEditorReset: false,
    });
  });

  it("sends a late joiner the current problem with no pick fields, and nothing to the others", async () => {
    const ctx = await setup();
    const alex = await connect(ctx.server.port, ctx.room.roomCode);
    await join(alex, "Alex");
    await pick(alex, [], TWO_SUM_ID);
    const alexLoads = countEvents(alex, SocketEvents.PROBLEM_LOADED);
    const blair = await connect(ctx.server.port, ctx.room.roomCode);
    const blairLoaded = waitForEvent<ProblemLoadedPayload>(blair, SocketEvents.PROBLEM_LOADED);

    await join(blair, "Blair");
    const payload = await blairLoaded;

    expect(payload.problem.id).toBe(TWO_SUM_ID);
    expect(pickOf(payload)).toEqual({
      pickedBy: undefined,
      isSwitch: undefined,
      isEditorReset: undefined,
    });
    expect(alexLoads()).toBe(0);
    // Proves the pick fields exist for a real pick, so the absence above is meaningful.
    const [repick] = await pick(alex, [blair], CONTAINS_DUPLICATE_ID);
    expect(pickOf(repick as ProblemLoadedPayload).pickedBy).toBe("Alex");
  });

  it("sends a reconnecting person the current problem with no pick fields", async () => {
    const { server, room, alex, blair, alexJoined } = await pairInRoom();
    await pick(alex, [blair], TWO_SUM_ID);
    const blairLoads = countEvents(blair, SocketEvents.PROBLEM_LOADED);
    alex.disconnect();
    await vi.waitFor(async () => {
      const user = (await room.read()).users.find((u) => u.id === alexJoined.userId);
      expect(user?.connected).toBe(false);
    });

    const back = await connect(server.port, room.roomCode);
    const loaded = waitForEvent<ProblemLoadedPayload>(back, SocketEvents.PROBLEM_LOADED);
    await join(back, "Alex", alexJoined.reconnectToken);
    const payload = await loaded;

    expect(payload.problem.id).toBe(TWO_SUM_ID);
    expect(pickOf(payload)).toEqual({
      pickedBy: undefined,
      isSwitch: undefined,
      isEditorReset: undefined,
    });
    expect(blairLoads()).toBe(0);
    const [repick] = await pick(blair, [back], CONTAINS_DUPLICATE_ID);
    expect(pickOf(repick as ProblemLoadedPayload).pickedBy).toBe("Blair");
  });
});

import type { RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-F27: the join payload tells the client whether import is on, from the server config.

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue([]),
  },
}));

type Json = Record<string, unknown>;

const logger = createLogger("silent");

describe("join payload: import flag (AC-F27)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(enableProblemImport: boolean, mode: "collaboration" | "interview") {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, mode);
    yjsDocs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => yjsDocs.get(code)),
      roomStore: store,
      enableProblemImport,
    });
    return { server, room };
  }

  /** Joins and returns the payload sent to the joiner (the one with its own tokens). */
  async function join(
    port: number,
    roomCode: string,
    displayName: string,
    reconnectToken?: string,
  ) {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const joined = waitForEvent<Json>(client, SocketEvents.USER_JOINED, {
      accept: (payload: Json) => Boolean(payload.reconnectToken),
    });
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const [payload] = await Promise.all([joined, synced]);
    return { client, payload };
  }

  it.each([
    [true, "collaboration"],
    [false, "collaboration"],
    [true, "interview"],
    [false, "interview"],
  ] as const)("sends isImportEnabled %s to a person joining a %s room", async (flag, mode) => {
    const { server, room } = await setup(flag, mode);

    const { payload } = await join(server.port, room.roomCode, "Alex");

    expect(payload.isImportEnabled).toBe(flag);
  });

  it.each([true, false])("sends the same flag (%s) to the second person", async (flag) => {
    const { server, room } = await setup(flag, "collaboration");
    await join(server.port, room.roomCode, "Alex");

    const { payload } = await join(server.port, room.roomCode, "Blair");

    expect(payload.isImportEnabled).toBe(flag);
  });

  it.each([
    true,
    false,
  ])("sends the flag (%s) again on a reconnect with the token (R-3)", async (flag) => {
    const { server, room } = await setup(flag, "collaboration");
    const first = await join(server.port, room.roomCode, "Alex");
    const token = first.payload.reconnectToken as string;
    first.client.disconnect();

    const { payload } = await join(server.port, room.roomCode, "Alex", token);

    expect(payload.reconnectToken).toBeTruthy();
    expect(payload.isImportEnabled).toBe(flag);
  });
});

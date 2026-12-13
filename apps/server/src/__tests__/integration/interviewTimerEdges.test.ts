import type { RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue([]),
  },
}));

const logger = createLogger("silent");

describe("interview timer edge cases", () => {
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

  async function interviewer(edit?: Parameters<RoomHandle["edit"]>[0]) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "interview");
    if (edit) await room.edit(edit);
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store });
    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Ivy" });
    await synced;
    return { client, room };
  }

  it("answers End before the first pick with an error and leaves the timer unstarted", async () => {
    const { client, room } = await interviewer();
    const error = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);

    client.emit(SocketEvents.INTERVIEWER_END);

    expect((await error).message).toMatch(/first problem/);
    const stored = await room.read();
    expect(stored.interviewStartedAt).toBeNull();
    expect(stored.interviewEndedAt).toBeNull();
  });

  it("answers a second End with an error and keeps the first end", async () => {
    const { client, room } = await interviewer((draft) => {
      draft.problemId = "00000000-0000-4000-8000-000000000001";
      draft.interviewStartedAt = new Date(Date.now() - 60_000);
    });
    const ended = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC, {
      accept: (state) => typeof state.interviewEndedAt === "string",
    });
    client.emit(SocketEvents.INTERVIEWER_END);
    const firstEnd = (await ended).interviewEndedAt;
    const error = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);

    client.emit(SocketEvents.INTERVIEWER_END);

    expect((await error).message).toMatch(/already ended/);
    expect((await room.read()).interviewEndedAt?.toISOString()).toBe(firstEnd);
  });

  it("sends the elapsed time the server measured in the End's room state", async () => {
    const { client } = await interviewer((draft) => {
      draft.problemId = "00000000-0000-4000-8000-000000000001";
      draft.interviewStartedAt = new Date(Date.now() - 60_000);
    });
    const ended = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC, {
      accept: (state) => typeof state.interviewEndedAt === "string",
    });

    client.emit(SocketEvents.INTERVIEWER_END);

    expect((await ended).interviewElapsedMs).toBeGreaterThanOrEqual(60_000);
  });
});

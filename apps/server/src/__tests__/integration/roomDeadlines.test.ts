import { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomDeadlineHandler } from "../../handlers/roomDeadlines.js";
import { type DeadlineKind, deadlineKindSchema } from "../../lib/deadlines/deadline.js";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import { registerGraceDeadlineTests } from "../helpers/graceDeadlineContract.js";
import { registerHintDeadlineTests } from "../helpers/hintDeadlineContract.js";
import { withFailingUpdates } from "../helpers/hintTestHelper.js";
import { createCapturingLogger } from "../helpers/logCaptureHelper.js";
import { type DeadlineSetup, WAIT } from "../helpers/roomDeadlineHarness.js";
import { memoryDeadlineSetup } from "../helpers/roomDeadlineSetups.js";

registerGraceDeadlineTests(memoryDeadlineSetup);
registerHintDeadlineTests(memoryDeadlineSetup);

describe("room deadline handler", () => {
  const logs = createCapturingLogger();
  // Unattached: the handler only emits to rooms with no sockets.
  const io = new Server();
  let deadlines: MemoryDeadlineScheduler;

  beforeEach(() => {
    deadlines = new MemoryDeadlineScheduler({ logger: logs.logger });
  });

  afterEach(async () => {
    await deadlines.stop();
    roomManager.resetRooms();
  });

  const deadlineFor = (kind: DeadlineKind, roomCode: string) => ({
    kind,
    roomCode,
    subject: "00000000-0000-4000-8000-0000000000aa",
    dueAt: Date.now(),
  });

  it.each(
    deadlineKindSchema.options,
  )("resolves %s for a room that no longer exists", async (kind) => {
    const store = new MemoryRoomStore({ cloneOnRead: true });
    const handler = createRoomDeadlineHandler({ io, store, logger: logs.logger, deadlines });

    await expect(handler(deadlineFor(kind, "abc-xyz"))).resolves.toBeUndefined();
    expect(deadlines.pendingCount()).toBe(0);
  });

  it.each(deadlineKindSchema.options)("rejects %s when the store update fails", async (kind) => {
    const failing = withFailingUpdates(new MemoryRoomStore({ cloneOnRead: true }));
    const { roomCode } = await failing.store.create("collaboration");
    const handler = createRoomDeadlineHandler({
      io,
      store: failing.store,
      logger: logs.logger,
      deadlines,
    });
    failing.failNextUpdates(1);

    await expect(handler(deadlineFor(kind, roomCode))).rejects.toThrow("room store unavailable");
  });
});

describe("room deadlines on a memory store", () => {
  let setup: DeadlineSetup;

  beforeEach(async () => {
    setup = await memoryDeadlineSetup.open();
  });

  afterEach(async () => {
    await setup.close();
  });

  it("cancels a room's deadlines when the room is destroyed outside a handler", async () => {
    const [app] = await setup.start(1);
    const roomCode = await setup.createRoom({ graceMs: 60_000 });
    await app.deadlines.schedule({
      kind: "grace_expiry",
      roomCode,
      subject: "user-1",
      dueAt: Date.now() + 60_000,
    });
    await vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(1), WAIT);

    await app.store.destroy(roomCode);

    await vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(0), WAIT);
  });
});

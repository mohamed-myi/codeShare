import { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomDeadlineHandler, startRoomDeadlines } from "../../handlers/roomDeadlines.js";
import { type DeadlineKind, deadlineKindSchema } from "../../lib/deadlines/deadline.js";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { sweepIdleRooms } from "../../lib/idleRoomSweep.js";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import { createRoomRuntime, type RoomRuntime } from "../../lib/roomRuntime.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { createTestConfig } from "../helpers/configHelper.js";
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
    const store = new MemoryRoomStore();
    const handler = createRoomDeadlineHandler({ io, store, logger: logs.logger, deadlines });

    await expect(handler(deadlineFor(kind, "abc-xyz"))).resolves.toBeUndefined();
    expect(deadlines.pendingCount()).toBe(0);
  });

  it.each(deadlineKindSchema.options)("rejects %s when the store update fails", async (kind) => {
    const failing = withFailingUpdates(new MemoryRoomStore());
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

describe("room deadlines in a room runtime", () => {
  const SELF = "11111111-1111-4111-8111-111111111111";
  const PEER = "22222222-2222-4222-8222-222222222222";
  const logger = createCapturingLogger().logger;
  // Unattached: no handler runs in these tests.
  const io = new Server();
  let bus: RoomBus;
  let runtime: RoomRuntime;

  beforeEach(async () => {
    bus = createRoomBus({ kind: "memory", keyPrefix: "test:", logger });
    runtime = createRoomRuntime({
      config: createTestConfig({ STATE_STORE: "memory" }),
      logger,
      bus,
      instanceId: SELF,
    });
    await runtime.closures.listen();
    startRoomDeadlines({
      io,
      store: runtime.store,
      logger,
      deadlines: runtime.deadlines,
      onRoomDestroy: runtime.closures.onRoomDestroy,
    });
  });

  afterEach(async () => {
    await runtime.deadlines.stop();
    await runtime.closures.close();
    await bus.close();
  });

  function pending(): number {
    if (!(runtime.deadlines instanceof MemoryDeadlineScheduler)) throw new Error("not memory");
    return runtime.deadlines.pendingCount();
  }

  async function roomWithDeadline(): Promise<string> {
    const { roomCode } = await runtime.store.create("collaboration");
    await runtime.deadlines.schedule({
      kind: "grace_expiry",
      roomCode,
      subject: "user-1",
      dueAt: Date.now() + 60_000,
    });
    expect(pending()).toBe(1);
    return roomCode;
  }

  it("cancels the deadlines of a room the idle sweep removes", async () => {
    const roomCode = await roomWithDeadline();
    await runtime.store.update(roomCode, (room) => {
      room.lastActivityAt = new Date(Date.now() - 120_000);
    });

    expect(await sweepIdleRooms({ store: runtime.store, idleRoomTtlMs: 60_000, logger })).toBe(1);

    await vi.waitFor(() => expect(pending()).toBe(0));
  });

  it("cancels a room's deadlines when another instance's destroy notice arrives", async () => {
    const roomCode = await roomWithDeadline();

    await bus.publishNotice({ type: "room_destroyed", roomCode, from: PEER });

    await vi.waitFor(() => expect(pending()).toBe(0));
  });
});

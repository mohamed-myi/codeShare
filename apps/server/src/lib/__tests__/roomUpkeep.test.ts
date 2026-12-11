import type { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import { createRoomBus, type RoomBus } from "../roomBus.js";
import { createRoomRuntime, type RoomRuntime } from "../roomRuntime.js";
import { startRoomUpkeep } from "../roomUpkeep.js";

const SWEEP_MS = 1_000;
const GRACE_MS = 5_000;

describe("startRoomUpkeep", () => {
  let bus: RoomBus;
  let runtime: RoomRuntime;
  let stop: (() => void) | undefined;
  const io = { to: () => ({ emit: vi.fn() }) } as unknown as Server;

  beforeEach(() => {
    vi.useFakeTimers();
    const { logger } = captureLogs();
    bus = createRoomBus({ kind: "memory", keyPrefix: "test:", logger });
    runtime = createRoomRuntime({
      config: createTestConfig({
        STATE_STORE: "memory",
        ROOM_GRACE_PERIOD_MS: GRACE_MS,
        ROOM_SWEEP_INTERVAL_MS: SWEEP_MS,
      }),
      logger,
      bus,
      instanceId: "11111111-1111-4111-8111-111111111111",
    });
  });

  afterEach(async () => {
    stop?.();
    await runtime.deadlines.stop();
    await bus.close();
    vi.useRealTimers();
  });

  it("ends a grace period no deadline ended, in memory mode too", async () => {
    const { roomCode } = await runtime.store.create("collaboration");
    await runtime.store.update(roomCode, (room) => {
      const alice = room.addUser("Alice", "peer", "socket-alice");
      room.addUser("Bob", "peer", "socket-bob");
      alice.connected = false;
      alice.socketId = null;
      alice.disconnectedAt = Date.now();
    });
    stop = startRoomUpkeep({
      rooms: runtime,
      config: createTestConfig({ ROOM_SWEEP_INTERVAL_MS: SWEEP_MS }),
      logger: captureLogs().logger,
      getIo: () => io,
      heldRooms: () => [],
    });

    await vi.advanceTimersByTimeAsync(GRACE_MS + SWEEP_MS);

    const room = await runtime.store.get(roomCode);
    expect(room?.users.map((user) => user.displayName)).toEqual(["Bob"]);
  });
});

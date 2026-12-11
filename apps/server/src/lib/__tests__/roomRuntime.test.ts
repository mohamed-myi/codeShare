import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createCapturingLogger } from "../../__tests__/helpers/logCaptureHelper.js";
import { appMetrics } from "../metrics/appMetrics.js";
import { metricsRegistry } from "../metrics/registry.js";
import { createRoomBus, type RoomBus } from "../roomBus.js";
import { createRoomRuntime, type RoomRuntime } from "../roomRuntime.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

describe("createRoomRuntime", () => {
  let bus: RoomBus;
  let runtime: RoomRuntime;

  beforeEach(async () => {
    vi.useFakeTimers();
    metricsRegistry.reset();
    const { logger } = createCapturingLogger();
    bus = createRoomBus({ kind: "memory", keyPrefix: "test:", logger });
    runtime = createRoomRuntime({
      config: createTestConfig({ STATE_STORE: "memory", MAX_ACTIVE_ROOMS: 2 }),
      logger,
      bus,
      instanceId: INSTANCE_ID,
    });
    await runtime.closures.listen();
  });

  afterEach(async () => {
    await runtime.closures.close();
    await bus.close();
    vi.useRealTimers();
  });

  it("runs as a single bound instance with no heartbeat in memory mode", async () => {
    expect(runtime.heartbeat).toBeUndefined();
    expect(runtime.instance.id).toBe(INSTANCE_ID);
    expect(runtime.instance.isBeating()).toBe(true);
    await expect(runtime.instance.liveness("another-instance")).resolves.toBe("unknown");
  });

  it("uses the configured room cap", async () => {
    await runtime.store.create("collaboration");
    await runtime.store.create("collaboration");

    await expect(runtime.store.create("collaboration")).rejects.toThrow();
  });

  it("counts each create and each removal once, whichever path removed the room", async () => {
    const first = await runtime.store.create("collaboration");
    const second = await runtime.store.create("interview");

    await runtime.store.destroy(first.roomCode);
    await runtime.store.destroy(first.roomCode);
    await runtime.store.destroyIf(second.roomCode, () => true);

    expect(appMetrics.roomsCreated.total()).toBe(2);
    expect(appMetrics.roomsDestroyed.total()).toBe(2);
  });

  it("runs local cleanup for a removed room: listeners and room timers", async () => {
    const { roomCode } = await runtime.store.create("collaboration");
    const listener = vi.fn();
    const roomTimer = vi.fn();
    runtime.closures.onRoomDestroy(listener);
    runtime.timers.set(roomCode, "user-1", 1_000, roomTimer);

    await runtime.store.destroy(roomCode);
    vi.advanceTimersByTime(1_000);

    expect(listener).toHaveBeenCalledExactlyOnceWith(roomCode);
    expect(roomTimer).not.toHaveBeenCalled();
  });
});

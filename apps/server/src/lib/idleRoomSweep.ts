import type { Logger } from "pino";
import type { ManagedRoomStore } from "../models/RoomStore.js";
import { isIdle } from "../models/roomLifecycle.js";
import type { RoomRepair } from "./deadInstanceRepair.js";
import { roomCodeLogFields } from "./logger.js";

export interface IdleRoomSweepOptions {
  // Every room in the store, so any instance can sweep a shared store.
  store: Pick<ManagedRoomStore, "destroyIf" | "listCodes">;
  idleRoomTtlMs: number;
  logger: Logger;
  /** Starts one sweep's repair, which runs on each room before its idle check. */
  startRepair?: () => RoomRepair;
}

/**
 * Destroys each room that is idle at the moment the store checks it. Returns the count.
 * The check runs inside destroyIf, so instances sweeping at once can't remove an active room.
 */
export async function sweepIdleRooms(
  options: IdleRoomSweepOptions,
  nowMs = Date.now(),
): Promise<number> {
  const idle = { idleTtlMs: options.idleRoomTtlMs, nowMs };
  let destroyed = 0;
  const repair = options.startRepair?.();
  for await (const roomCode of options.store.listCodes()) {
    await repair?.(roomCode);
    try {
      if (await options.store.destroyIf(roomCode, (room) => isIdle(room, idle))) {
        destroyed += 1;
      }
    } catch (err) {
      options.logger.error(
        { event: "idle_room_sweep_failed", err, ...roomCodeLogFields(roomCode) },
        "Failed to check an idle room; the next sweep tries again",
      );
    }
  }
  return destroyed;
}

/** Sweeps on an interval and skips a tick while the last sweep still runs. Returns a stop function. */
export function startIdleRoomSweep(
  options: IdleRoomSweepOptions & { intervalMs: number },
): () => void {
  let running = false;
  const sweep = async () => {
    running = true;
    try {
      const destroyed = await sweepIdleRooms(options);
      if (destroyed > 0) {
        options.logger.info({
          event: "idle_rooms_destroyed",
          destroyed_rooms: destroyed,
          idle_room_ttl_ms: options.idleRoomTtlMs,
        });
      }
    } catch (err) {
      options.logger.error({ event: "idle_room_sweep_failed", err }, "Idle room sweep failed");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    if (!running) void sweep();
  }, options.intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

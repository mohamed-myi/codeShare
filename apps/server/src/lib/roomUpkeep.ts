import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { Config } from "../config.js";
import { deadInstanceRepair } from "./deadInstanceRepair.js";
import { startIdleRoomSweep } from "./idleRoomSweep.js";
import { overdueGraceRepair } from "./overdueGraceRepair.js";
import { announceReleasedUsers } from "./releasedUsers.js";
import type { RoomRuntime } from "./roomRuntime.js";
import { startRoomTouch } from "./roomTouch.js";

const TOUCH_INTERVAL_MS = 60_000;

export interface RoomUpkeepOptions {
  rooms: Pick<
    RoomRuntime,
    "store" | "closures" | "instance" | "heartbeat" | "deadlines" | "interviewerBackend"
  >;
  config: Pick<Config, "ROOM_IDLE_TTL_MS" | "ROOM_SWEEP_INTERVAL_MS">;
  logger: Logger;
  /** Undefined until the server listens. */
  getIo: () => Server | undefined;
  /** Rooms this instance holds Socket.io sockets or Yjs connections for. */
  heldRooms: () => readonly string[];
  touchIntervalMs?: number;
}

/** Starts the idle sweep, dead-instance repair and room touch. Returns a stop function. */
export function startRoomUpkeep(options: RoomUpkeepOptions): () => void {
  const { rooms, logger } = options;
  // Only a shared store has other instances whose users can be left behind.
  const startDeadRepair = rooms.heartbeat
    ? deadInstanceRepair({
        store: rooms.store,
        instance: rooms.instance,
        logger,
        onUsersReleased: announceReleasedUsers({
          getIo: options.getIo,
          deadlines: rooms.deadlines,
          logger,
        }),
      })
    : undefined;
  const endOverdueGrace = overdueGraceRepair({
    store: rooms.store,
    getIo: options.getIo,
    deadlines: rooms.deadlines,
    logger,
  });
  const stopSweep = startIdleRoomSweep({
    store: rooms.store,
    idleRoomTtlMs: options.config.ROOM_IDLE_TTL_MS,
    intervalMs: options.config.ROOM_SWEEP_INTERVAL_MS,
    logger,
    startRepair: () => {
      const releaseDead = startDeadRepair?.();
      return async (roomCode) => {
        await releaseDead?.(roomCode);
        await endOverdueGrace(roomCode);
      };
    },
  });
  const stopTouch = startRoomTouch({
    store: rooms.store,
    heldRooms: options.heldRooms,
    interviewerStore: rooms.interviewerBackend.store,
    onRoomGone: (roomCode) => rooms.closures.cleanUp(roomCode),
    logger,
    intervalMs: options.touchIntervalMs ?? TOUCH_INTERVAL_MS,
  });
  return () => {
    stopSweep();
    stopTouch();
  };
}

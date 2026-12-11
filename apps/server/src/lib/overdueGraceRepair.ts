import type { Logger } from "pino";
import type { Server } from "socket.io";
import { expireGracePeriod } from "../handlers/graceExpiry.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { RoomRepair } from "./deadInstanceRepair.js";
import type { DeadlineScheduler } from "./deadlines/deadline.js";
import { roomCodeLogFields } from "./logger.js";

export interface OverdueGraceRepairOptions {
  store: RoomStore;
  /** Undefined until the server listens. */
  getIo: () => Server | undefined;
  deadlines: DeadlineScheduler;
  logger: Logger;
}

/**
 * Ends grace periods that no deadline ended, such as after a failed schedule. It runs the
 * deadline's own handler, whose re-check inside the update lets only 1 sweeper remove a user.
 */
export function overdueGraceRepair(options: OverdueGraceRepairOptions): RoomRepair {
  return async (roomCode) => {
    const io = options.getIo();
    if (!io) return;
    const deps = { io, store: options.store, logger: options.logger, deadlines: options.deadlines };
    try {
      const snapshot = await options.store.get(roomCode);
      if (!snapshot) return;
      for (const { userId, dueAt } of overdueUsers(snapshot, Date.now())) {
        await expireGracePeriod(deps, { kind: "grace_expiry", roomCode, subject: userId, dueAt });
      }
    } catch (err) {
      options.logger.error(
        { event: "overdue_grace_repair_failed", err, ...roomCodeLogFields(roomCode) },
        "Could not end an overdue grace period; the next sweep tries again",
      );
    }
  };
}

function overdueUsers(room: Room, nowMs: number): Array<{ userId: string; dueAt: number }> {
  return room.users.flatMap((user) => {
    if (user.connected || user.socketId !== null || user.disconnectedAt === null) return [];
    const dueAt = user.disconnectedAt + room.gracePeriodMs;
    return dueAt <= nowMs ? [{ userId: user.id, dueAt }] : [];
  });
}

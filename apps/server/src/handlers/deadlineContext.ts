import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { DeadlineKey, DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { roomCodeLogFields } from "../lib/logger.js";
import type { RoomStore } from "../models/RoomStore.js";

/** What a deadline handler needs. It can run on any instance, with no socket. */
export interface RoomDeadlineDeps {
  io: Server;
  store: RoomStore;
  logger: Logger;
  deadlines: DeadlineScheduler;
}

export interface DeadlineCancelTarget {
  deadlines: DeadlineScheduler;
  logger: Logger;
}

/** Never rejects. A deadline that stays finds nothing to do when it runs. */
export async function cancelDeadline(
  target: DeadlineCancelTarget,
  key: DeadlineKey,
  logFields: Record<string, unknown>,
): Promise<void> {
  try {
    await target.deadlines.cancel(key);
  } catch (err) {
    target.logger.warn(
      { event: "deadline_cancel_failed", err, ...logFields, deadline_kind: key.kind },
      "Failed to cancel a deadline; its handler will find nothing to do",
    );
  }
}

/** Never rejects. Deadlines that stay find no room when they run. */
export async function cancelRoomDeadlines(
  target: DeadlineCancelTarget,
  roomCode: string,
): Promise<void> {
  try {
    await target.deadlines.cancelRoom(roomCode);
  } catch (err) {
    target.logger.warn(
      { event: "room_deadlines_cancel_failed", err, ...roomCodeLogFields(roomCode) },
      "Failed to cancel a destroyed room's deadlines; their handlers will find no room",
    );
  }
}

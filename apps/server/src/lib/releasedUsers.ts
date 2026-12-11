import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { scheduleGraceExpiry } from "../handlers/graceExpiry.js";
import type { ReleasedUser } from "../models/roomLifecycle.js";
import type { DeadlineScheduler } from "./deadlines/deadline.js";
import { roomCodeLogFields } from "./logger.js";

export interface ReleasedUsersDeps {
  /** Undefined until the server listens. */
  getIo: () => Server | undefined;
  deadlines: DeadlineScheduler;
  logger: Logger;
}

/** Runs after a release commits. Never rejects. */
export type OnUsersReleased = (roomCode: string, users: readonly ReleasedUser[]) => Promise<void>;

/** Tells the room who left and starts their grace periods, so any instance can remove them. */
export function announceReleasedUsers(deps: ReleasedUsersDeps): OnUsersReleased {
  return async (roomCode, users) => {
    const io = deps.getIo();
    await Promise.all(
      users.map(async ({ userId, graceEndsAtMs }) => {
        io?.to(roomCode).emit(SocketEvents.USER_LEFT, { userId });
        try {
          await scheduleGraceExpiry(deps.deadlines, { roomCode, userId, dueAt: graceEndsAtMs });
        } catch (err) {
          deps.logger.warn(
            {
              event: "released_user_grace_failed",
              err,
              ...roomCodeLogFields(roomCode),
              user_id: userId,
            },
            "Could not start a released user's grace period; they keep the seat until they return or the room goes idle",
          );
        }
      }),
    );
  };
}

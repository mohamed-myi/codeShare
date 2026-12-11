import { SocketEvents, type UserLeftPayload } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { scheduleGraceExpiry } from "../handlers/graceExpiry.js";
import type { ReleasedSeat } from "../models/connectionOwner.js";
import type { DeadlineScheduler } from "./deadlines/deadline.js";
import { roomCodeLogFields } from "./logger.js";
import { withStateVersion } from "./stateVersion.js";

export interface ReleasedUsersDeps {
  /** Undefined until the server listens. */
  getIo: () => Server | undefined;
  deadlines: DeadlineScheduler;
  logger: Logger;
}

/** Runs after a release commits, with the version it committed. Never rejects. */
export type OnUsersReleased = (
  roomCode: string,
  users: readonly ReleasedSeat[],
  stateVersion?: number,
) => Promise<void>;

/** Tells the room who left and starts their grace periods, so any instance can remove them. */
export function announceReleasedUsers(deps: ReleasedUsersDeps): OnUsersReleased {
  return async (roomCode, users, stateVersion) => {
    const io = deps.getIo();
    await Promise.all(
      users.map(async ({ userId, graceEndsAtMs, socketId }) => {
        // Like a normal disconnect: everyone but the user's own socket, which may still be open.
        const left: UserLeftPayload = { userId };
        io?.to(roomCode)
          .except(socketId)
          .emit(SocketEvents.USER_LEFT, withStateVersion(left, stateVersion));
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

import { SocketEvents } from "@codeshare/shared";
import { handlerLogContext } from "../lib/handlerContext.js";
import { roomManager } from "../models/RoomManager.js";
import {
  type GraceExpiryOutcome,
  isEmpty,
  markDisconnected,
  removeExpiredUser,
} from "../models/roomLifecycle.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

type RemovedUser = Extract<GraceExpiryOutcome, { kind: "removed" }>;

export async function handleDisconnect(context: RoomHandlerContext): Promise<void> {
  const roomCode = context.socket.data.roomCode as string | undefined;
  if (!roomCode) {
    return;
  }

  try {
    const left = await context.store.update(roomCode, (room) =>
      markDisconnected(room, context.socket.id),
    );
    if (!left) {
      return;
    }

    context.socket.to(roomCode).emit(SocketEvents.USER_LEFT, { userId: left.userId });
    scheduleGraceExpiry(context, roomCode, left.userId);

    context.logger.info(
      {
        event: "room_user_disconnected",
        ...handlerLogContext(roomCode, context.socket),
        user_id: left.userId,
      },
      "User disconnected, grace period started",
    );
  } catch (err) {
    context.logger.error(
      {
        event: "room_disconnect_failed",
        err,
        socket_id: context.socket.id,
        ...handlerLogContext(roomCode, context.socket),
      },
      "Failed to release user after disconnect",
    );
  }
}

/** Stops the grace timer of a user who came back. */
export function cancelGraceTimer(roomCode: string, userId: string): void {
  roomManager.getRoom(roomCode)?.cancelGracePeriod(userId);
}

// Grace timers belong to this process, so they stay on the in-memory room.
function scheduleGraceExpiry(context: RoomHandlerContext, roomCode: string, userId: string): void {
  const room = roomManager.getRoom(roomCode);
  if (!room) {
    return;
  }
  room.cancelGracePeriod(userId);
  room.startGracePeriod(userId, () => {
    void expireGracePeriod(context, roomCode, userId);
  });
}

async function expireGracePeriod(
  context: RoomHandlerContext,
  roomCode: string,
  userId: string,
): Promise<void> {
  let outcome: GraceExpiryOutcome | undefined;
  try {
    outcome = await context.store.update(roomCode, (room) => removeExpiredUser(room, userId));
  } catch (err) {
    context.logger.error(
      {
        event: "room_grace_expiry_failed",
        err,
        ...handlerLogContext(roomCode, context.socket),
        user_id: userId,
      },
      "Failed to remove user after grace period; retrying later",
    );
    scheduleGraceExpiry(context, roomCode, userId);
    return;
  }
  if (!outcome || outcome.kind === "kept") {
    return;
  }

  context.logger.info(
    {
      event: "room_user_removed_after_grace_period",
      ...handlerLogContext(roomCode, context.socket),
      user_id: userId,
    },
    "User removed after grace period",
  );
  if (outcome.remainingUsers > 0) {
    announceTokenRotation(context, roomCode, outcome.yjsToken);
    return;
  }
  await destroyEmptyRoom(context, roomCode, outcome);
}

function announceTokenRotation(
  context: RoomHandlerContext,
  roomCode: string,
  yjsToken: string,
): void {
  context.io.to(roomCode).emit(SocketEvents.YJS_TOKEN_ROTATED, { yjsToken });
  context.logger.info(
    {
      event: "yjs_token_rotated",
      ...handlerLogContext(roomCode, context.socket),
      reason: "user_removed",
    },
    "Yjs token rotated after user removal",
  );
}

async function destroyEmptyRoom(
  context: RoomHandlerContext,
  roomCode: string,
  removed: RemovedUser,
): Promise<void> {
  try {
    // A user may have joined since the removal, so destroy only if the room is still empty.
    const destroyed = await context.store.destroyIf(roomCode, isEmpty);
    if (!destroyed) {
      return;
    }
    context.logger.info(
      {
        event: "room_destroyed",
        ...handlerLogContext(roomCode, context.socket),
        duration_ms: Date.now() - removed.createdAtMs,
        submissions_used: removed.submissionsUsed,
      },
      "Room destroyed (empty after grace period)",
    );
  } catch (err) {
    // The idle room sweep removes it later.
    context.logger.error(
      {
        event: "room_destroy_failed",
        err,
        ...handlerLogContext(roomCode, context.socket),
      },
      "Failed to destroy empty room after grace period",
    );
  }
}

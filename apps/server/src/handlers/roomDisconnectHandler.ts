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

// Wait before each retry of a failed release write. A failed write leaves the user seated.
const RELEASE_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

export interface ReleaseRetry {
  roomCode: string;
  // Timer key. Kept with the grace timers so destroying the room clears it.
  key: string;
  attempt: number;
}

/** Schedules the next try of a failed release. Returns its delay, or null when none is left. */
export function scheduleReleaseRetry(retry: ReleaseRetry, run: () => void): number | null {
  const delayMs = RELEASE_RETRY_DELAYS_MS[retry.attempt];
  const room = roomManager.getRoom(retry.roomCode);
  if (delayMs === undefined || !room) {
    return null;
  }
  room.startGracePeriod(retry.key, run, delayMs);
  return delayMs;
}

interface SocketRelease {
  roomCode: string;
  socketId: string;
  // Time of the disconnect, kept across retries so they don't extend the grace period.
  nowMs: number;
  attempt: number;
}

export async function handleDisconnect(context: RoomHandlerContext): Promise<void> {
  const roomCode = context.socket.data.roomCode as string | undefined;
  if (!roomCode) {
    return;
  }
  await releaseSocket(context, {
    roomCode,
    socketId: context.socket.id,
    nowMs: Date.now(),
    attempt: 0,
  });
}

/** Stops the grace timer of a user who came back. */
export function cancelGraceTimer(roomCode: string, userId: string): void {
  roomManager.getRoom(roomCode)?.cancelGracePeriod(userId);
}

export interface GraceTimer {
  roomCode: string;
  userId: string;
  // Defaults to the room's grace period.
  delayMs?: number;
}

/** Starts or restarts a user's grace timer. */
export function scheduleGraceExpiry(context: RoomHandlerContext, timer: GraceTimer): void {
  // Grace timers belong to this process, so they stay on the in-memory room.
  const room = roomManager.getRoom(timer.roomCode);
  if (!room) {
    return;
  }
  room.cancelGracePeriod(timer.userId);
  room.startGracePeriod(
    timer.userId,
    () => {
      void expireGracePeriod(context, timer.roomCode, timer.userId);
    },
    timer.delayMs,
  );
}

async function releaseSocket(context: RoomHandlerContext, release: SocketRelease): Promise<void> {
  let left: { userId: string } | null | undefined;
  try {
    left = await context.store.update(release.roomCode, (room) => markDisconnected(room, release));
  } catch (err) {
    retryRelease(context, release, err);
    return;
  }
  if (!left) {
    return;
  }

  context.socket.to(release.roomCode).emit(SocketEvents.USER_LEFT, { userId: left.userId });
  scheduleGraceExpiry(context, { roomCode: release.roomCode, userId: left.userId });
  context.logger.info(
    {
      event: "room_user_disconnected",
      ...handlerLogContext(release.roomCode, context.socket),
      user_id: left.userId,
      attempt: release.attempt + 1,
    },
    "User disconnected, grace period started",
  );
}

function retryRelease(context: RoomHandlerContext, release: SocketRelease, err: unknown): void {
  const fields = {
    err,
    socket_id: release.socketId,
    ...handlerLogContext(release.roomCode, context.socket),
    attempt: release.attempt + 1,
  };
  const delayMs = scheduleReleaseRetry(
    { roomCode: release.roomCode, key: `disconnect:${release.socketId}`, attempt: release.attempt },
    () => {
      void releaseSocket(context, { ...release, attempt: release.attempt + 1 });
    },
  );
  if (delayMs === null) {
    context.logger.error(
      { event: "room_disconnect_retries_exhausted", ...fields },
      "Gave up releasing user after disconnect",
    );
    return;
  }
  context.logger.warn(
    { event: "room_disconnect_failed", ...fields, retry_in_ms: delayMs },
    "Failed to release user after disconnect; retrying",
  );
}

async function expireGracePeriod(
  context: RoomHandlerContext,
  roomCode: string,
  userId: string,
): Promise<void> {
  const request = { userId, nowMs: Date.now() };
  let outcome: GraceExpiryOutcome | undefined;
  try {
    outcome = await context.store.update(roomCode, (room) => removeExpiredUser(room, request));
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
    scheduleGraceExpiry(context, { roomCode, userId });
    return;
  }
  if (!outcome || outcome.kind === "kept") {
    return;
  }
  if (outcome.kind === "pending") {
    // The user disconnected again after this timer started.
    scheduleGraceExpiry(context, { roomCode, userId, delayMs: outcome.remainingMs });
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
    announceTokenRotation(context, roomCode, outcome);
    return;
  }
  await destroyEmptyRoom(context, roomCode, outcome);
}

function announceTokenRotation(
  context: RoomHandlerContext,
  roomCode: string,
  removed: RemovedUser,
): void {
  // Seated sockets only. A socket still waiting for its seat is in the room but gets no token.
  // An empty list would make io.to() reach every socket.
  if (removed.connectedSocketIds.length > 0) {
    context.io
      .to(removed.connectedSocketIds)
      .emit(SocketEvents.YJS_TOKEN_ROTATED, { yjsToken: removed.yjsToken });
  }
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

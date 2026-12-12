import {
  type RoomLeaveAck,
  SocketEvents,
  type UserDepartedPayload,
  type UserLeftPayload,
} from "@codeshare/shared";
import { handlerLogContext } from "../lib/handlerContext.js";
import { type Committed, committed, emitVersioned } from "../lib/stateVersion.js";
import {
  type DepartedUser,
  markDisconnected,
  markLeft,
  type ReleasedUser,
} from "../models/roomLifecycle.js";
import { cancelDeadline } from "./deadlineContext.js";
import { type GraceExpiry, graceKey, scheduleGraceExpiry } from "./graceExpiry.js";
import { scheduleReleaseRetry } from "./releaseRetries.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

interface SocketRelease {
  roomCode: string;
  socketId: string;
  // Time of the disconnect, kept across retries so they don't extend the grace period.
  nowMs: number;
  attempt: number;
}

export interface GraceArming extends GraceExpiry {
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

/**
 * Leave room: tells the others who left. The seat stays until the socket closes and the grace
 * period ends, and that removal sends no second notice. Acks once the leave is saved or failed,
 * so the client can wait for it before it closes the socket.
 */
export async function handleRoomLeave(
  context: RoomHandlerContext,
  ack?: (reply: RoomLeaveAck) => void,
): Promise<void> {
  const ok = await recordLeave(context);
  ack?.({ ok });
}

/** Returns false only when the leave couldn't be saved. A repeated leave counts as saved. */
async function recordLeave(context: RoomHandlerContext): Promise<boolean> {
  const roomCode = context.socket.data.roomCode as string | undefined;
  if (!roomCode) {
    return false;
  }
  let left: Committed<DepartedUser | null> | undefined;
  try {
    left = await context.store.update(
      roomCode,
      committed((room) => markLeft(room, context.socket.id)),
    );
  } catch (err) {
    context.logger.error(
      { event: "room_leave_failed", err, ...handlerLogContext(roomCode, context.socket) },
      "Failed to record a leave",
    );
    return false;
  }
  const departed = left?.value;
  if (!left || !departed) {
    return true;
  }
  const payload: UserDepartedPayload = { ...departed };
  emitVersioned(context.socket.to(roomCode), SocketEvents.USER_DEPARTED, {
    ...payload,
    stateVersion: left.stateVersion,
  });
  context.logger.info(
    {
      event: "room_user_left",
      ...handlerLogContext(roomCode, context.socket),
      user_id: departed.userId,
    },
    "User pressed Leave room",
  );
  return true;
}

/** Ends a user's grace period early, as when they come back. Never rejects. */
export function cancelGraceExpiry(
  context: RoomHandlerContext,
  roomCode: string,
  userId: string,
): Promise<void> {
  return cancelDeadline(
    { deadlines: context.deps.deadlines, logger: context.logger },
    graceKey(roomCode, userId),
    { ...handlerLogContext(roomCode, context.socket), user_id: userId },
  );
}

/** Starts a released user's grace period. Never rejects: a failed schedule is retried here. */
export async function armGraceExpiry(
  context: RoomHandlerContext,
  arming: GraceArming,
): Promise<void> {
  try {
    await scheduleGraceExpiry(context.deps.deadlines, arming);
  } catch (err) {
    retryGraceArming(context, arming, err);
  }
}

function retryGraceArming(context: RoomHandlerContext, arming: GraceArming, err: unknown): void {
  const fields = {
    err,
    ...handlerLogContext(arming.roomCode, context.socket),
    user_id: arming.userId,
    attempt: arming.attempt + 1,
  };
  const delayMs = scheduleReleaseRetry(
    context.deps.timers,
    { roomCode: arming.roomCode, key: `grace:${arming.userId}`, attempt: arming.attempt },
    () => {
      void armGraceExpiry(context, { ...arming, attempt: arming.attempt + 1 });
    },
  );
  if (delayMs === null) {
    context.logger.error(
      { event: "room_grace_schedule_retries_exhausted", ...fields },
      "Gave up starting a grace period; the user keeps their seat until they return",
    );
    return;
  }
  context.logger.warn(
    { event: "room_grace_schedule_failed", ...fields, retry_in_ms: delayMs },
    "Failed to start a grace period; retrying",
  );
}

async function releaseSocket(context: RoomHandlerContext, release: SocketRelease): Promise<void> {
  let released: Committed<ReleasedUser | null> | undefined;
  try {
    // A retry is safe: once committed, the mutator finds no connected user on this socket.
    released = await context.store.update(
      release.roomCode,
      committed((room) => markDisconnected(room, release)),
    );
  } catch (err) {
    retryRelease(context, release, err);
    return;
  }
  const left = released?.value;
  if (!released || !left) {
    return;
  }

  const payload: UserLeftPayload = { userId: left.userId };
  emitVersioned(context.socket.to(release.roomCode), SocketEvents.USER_LEFT, {
    ...payload,
    stateVersion: released.stateVersion,
  });
  context.logger.info(
    {
      event: "room_user_disconnected",
      ...handlerLogContext(release.roomCode, context.socket),
      user_id: left.userId,
      attempt: release.attempt + 1,
    },
    "User disconnected, grace period started",
  );
  await armGraceExpiry(context, {
    roomCode: release.roomCode,
    userId: left.userId,
    // From the disconnect, so retries don't make it later.
    dueAt: left.graceEndsAtMs,
    attempt: 0,
  });
}

function retryRelease(context: RoomHandlerContext, release: SocketRelease, err: unknown): void {
  const fields = {
    err,
    socket_id: release.socketId,
    ...handlerLogContext(release.roomCode, context.socket),
    attempt: release.attempt + 1,
  };
  const delayMs = scheduleReleaseRetry(
    context.deps.timers,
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

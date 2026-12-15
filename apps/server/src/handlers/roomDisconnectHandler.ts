import {
  type RoomLeaveAck,
  SocketEvents,
  type UserDepartedPayload,
  type UserLeftPayload,
} from "@codeshare/shared";
import { handlerLogContext } from "../lib/handlerContext.js";
import { type Committed, committed, emitVersioned } from "../lib/stateVersion.js";
import type { LeaveState } from "../middleware/authMiddleware.js";
import { cancelHintRequestOnDisconnect, type ResolvedHintRequest } from "../models/hintRequests.js";
import {
  type LeavingUserRemoval,
  markDisconnected,
  type ReleasedUser,
  removeLeavingUser,
} from "../models/roomLifecycle.js";
import { cancelDeadline } from "./deadlineContext.js";
import {
  announceTokenRotation,
  type GraceExpiry,
  graceKey,
  scheduleGraceExpiry,
} from "./graceExpiry.js";
import { announceHintCancellation } from "./hintHandler.js";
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
 * Leave room: removes the user on this socket at once, so the seat is free. From the moment
 * the leave starts, the auth middleware drops every other event from this socket. Acks right
 * after the commit, then tells the others and clears a pending hint.
 */
export async function handleRoomLeave(
  context: RoomHandlerContext,
  ack?: (reply: RoomLeaveAck) => void,
): Promise<void> {
  const { socket } = context;
  if (socket.data.leaveState === "left") {
    ack?.({ ok: true });
    return;
  }
  const roomCode = socket.data.roomCode as string | undefined;
  if (!roomCode) {
    ack?.({ ok: false });
    return;
  }
  // Set before the store update, so events that arrive while it runs are dropped.
  setLeaveState(socket, "leaving");
  const count = socket.data.pendingLeaves as number | undefined;
  socket.data.pendingLeaves = (count ?? 0) + 1;
  const left = await commitLeave(context, roomCode);
  socket.data.pendingLeaves--;
  const removal = left?.value;
  if (!left || !removal) {
    // A concurrent leave on this socket may have recorded it first.
    if (isLeft(socket)) {
      ack?.({ ok: true });
      return;
    }
    if (socket.data.pendingLeaves === 0) setLeaveState(socket, undefined);
    ack?.({ ok: false });
    return;
  }
  setLeaveState(socket, "left");
  ack?.({ ok: true });
  announceLeave(context, roomCode, { ...removal, stateVersion: left.stateVersion });
  const exit = {
    ...context,
    roomCode,
    deps: { store: context.store, deadlines: context.deps.deadlines },
  };
  if (removal.cancelled) announceHintCancellation(exit, removal.cancelled);
}

function setLeaveState(socket: RoomHandlerContext["socket"], state: LeaveState | undefined): void {
  socket.data.leaveState = state;
}

function isLeft(socket: RoomHandlerContext["socket"]): boolean {
  return socket.data.leaveState === "left";
}

/** Null or a null value when the room is gone or no user is seated on this socket. */
async function commitLeave(
  context: RoomHandlerContext,
  roomCode: string,
): Promise<
  | Committed<(LeavingUserRemoval & { cancelled: ResolvedHintRequest | null }) | null>
  | undefined
  | null
> {
  const request = { socketId: context.socket.id, nowMs: Date.now() };
  try {
    return await context.store.update(
      roomCode,
      committed((room) => {
        const removal = removeLeavingUser(room, request);
        if (!removal) return null;
        // Cancel before anyone can claim the newly freed seat.
        return { ...removal, cancelled: cancelHintRequestOnDisconnect(room, request) };
      }),
    );
  } catch (err) {
    context.logger.error(
      { event: "room_leave_failed", err, ...handlerLogContext(roomCode, context.socket) },
      "Failed to record a leave",
    );
    return null;
  }
}

function announceLeave(
  context: RoomHandlerContext,
  roomCode: string,
  removal: LeavingUserRemoval & { stateVersion: number },
): void {
  const { socket } = context;
  const payload: UserDepartedPayload = { ...removal.departed };
  emitVersioned(socket.to(roomCode), SocketEvents.USER_DEPARTED, {
    ...payload,
    stateVersion: removal.stateVersion,
  });
  announceTokenRotation(context, roomCode, removal);
  void socket.leave(roomCode);
  context.logger.info(
    {
      event: "room_user_left",
      ...handlerLogContext(roomCode, socket),
      user_id: removal.departed.userId,
      remaining_users: removal.remainingUsers,
    },
    "User pressed Leave room and was removed",
  );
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

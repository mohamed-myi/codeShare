import { SocketEvents, type UserDepartedPayload } from "@codeshare/shared";
import type { Deadline, DeadlineKey, DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { roomCodeLogFields } from "../lib/logger.js";
import { committed, emitVersioned } from "../lib/stateVersion.js";
import { type GraceExpiryOutcome, isEmpty, removeExpiredUser } from "../models/roomLifecycle.js";
import { cancelRoomDeadlines, type RoomDeadlineDeps } from "./deadlineContext.js";

type RemovedUser = Extract<GraceExpiryOutcome, { kind: "removed" }>;

export interface GraceExpiry {
  roomCode: string;
  userId: string;
  // From this instance's clock.
  dueAt: number;
}

export function graceKey(roomCode: string, userId: string): DeadlineKey {
  return { kind: "grace_expiry", roomCode, subject: userId };
}

/** Starts or restarts a user's grace period. */
export function scheduleGraceExpiry(
  deadlines: DeadlineScheduler,
  grace: GraceExpiry,
): Promise<void> {
  return deadlines.schedule({ ...graceKey(grace.roomCode, grace.userId), dueAt: grace.dueAt });
}

/** Deadline handler: removes the user if their grace period ended. Store errors reject. */
export async function expireGracePeriod(deps: RoomDeadlineDeps, deadline: Deadline): Promise<void> {
  const { roomCode, subject: userId } = deadline;
  const request = { userId, nowMs: Date.now() };
  const removal = await deps.store.update(
    roomCode,
    committed((room) => removeExpiredUser(room, request)),
  );
  const outcome = removal?.value;
  if (!removal || !outcome || outcome.kind === "kept") {
    return;
  }
  if (outcome.kind === "pending") {
    // The user disconnected again after this deadline was set, or it ran early.
    const dueAt = Date.now() + outcome.remainingMs;
    await scheduleGraceExpiry(deps.deadlines, { roomCode, userId, dueAt });
    return;
  }

  deps.logger.info(
    {
      event: "room_user_removed_after_grace_period",
      ...roomCodeLogFields(roomCode),
      user_id: userId,
    },
    "User removed after grace period",
  );
  if (outcome.remainingUsers > 0) {
    const removedUser = { ...outcome, stateVersion: removal.stateVersion };
    announceDeparture(deps, removedUser);
    announceTokenRotation(deps, roomCode, removedUser);
    return;
  }
  await destroyEmptyRoom(deps, roomCode, outcome);
}

/** Tells the seated others the user is gone for good, unless their Leave room already did. */
function announceDeparture(
  deps: RoomDeadlineDeps,
  removedUser: RemovedUser & { stateVersion: number },
): void {
  const { departed, connectedSocketIds, stateVersion } = removedUser;
  if (!departed || connectedSocketIds.length === 0) return;
  const payload: UserDepartedPayload = { ...departed };
  emitVersioned(deps.io.to(connectedSocketIds), SocketEvents.USER_DEPARTED, {
    ...payload,
    stateVersion,
  });
}

export interface TokenRotation {
  yjsToken: string;
  connectedSocketIds: string[];
  stateVersion: number;
}

/** Sends the rotated Yjs token to the seated sockets after a user was removed. */
export function announceTokenRotation(
  deps: Pick<RoomDeadlineDeps, "io" | "logger">,
  roomCode: string,
  removed: TokenRotation,
): void {
  // Seated sockets only. A socket still waiting for its seat is in the room but gets no token.
  // An empty list would make io.to() reach every socket.
  if (removed.connectedSocketIds.length > 0) {
    emitVersioned(deps.io.to(removed.connectedSocketIds), SocketEvents.YJS_TOKEN_ROTATED, {
      yjsToken: removed.yjsToken,
      stateVersion: removed.stateVersion,
    });
  }
  deps.logger.info(
    { event: "yjs_token_rotated", ...roomCodeLogFields(roomCode), reason: "user_removed" },
    "Yjs token rotated after user removal",
  );
}

async function destroyEmptyRoom(
  deps: RoomDeadlineDeps,
  roomCode: string,
  removed: RemovedUser,
): Promise<void> {
  let destroyed: boolean;
  try {
    // A user may have joined since the removal, so destroy only if the room is still empty.
    destroyed = await deps.store.destroyIf(roomCode, isEmpty);
  } catch (err) {
    // The user is already removed, so a retry has nothing to do. The idle sweep removes the room.
    deps.logger.error(
      { event: "room_destroy_failed", err, ...roomCodeLogFields(roomCode) },
      "Failed to destroy empty room after grace period",
    );
    return;
  }
  if (!destroyed) {
    return;
  }
  deps.logger.info(
    {
      event: "room_destroyed",
      ...roomCodeLogFields(roomCode),
      duration_ms: Date.now() - removed.createdAtMs,
      submissions_used: removed.submissionsUsed,
    },
    "Room destroyed (empty after grace period)",
  );
  await cancelRoomDeadlines(deps, roomCode);
}

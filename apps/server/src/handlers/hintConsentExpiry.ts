import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { Deadline, DeadlineKey, DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { roomCodeLogFields } from "../lib/logger.js";
import { emitVersioned } from "../lib/stateVersion.js";
import { expireHintRequest, type ResolvedHintRequest } from "../models/hintRequests.js";
import { cancelDeadline, type RoomDeadlineDeps } from "./deadlineContext.js";
import type { HintContext } from "./hintContext.js";

/** Where a resolved request is announced from: a socket's handler or a deadline handler. */
export interface DenialTarget {
  io: Server;
  logger: Logger;
  deadlines: DeadlineScheduler;
  roomCode: string;
  logFields: Record<string, string>;
}

export function consentKey(roomCode: string, requestId: string): DeadlineKey {
  return { kind: "hint_consent_timeout", roomCode, subject: requestId };
}

export function scheduleConsentTimeout(
  deadlines: DeadlineScheduler,
  timeout: { roomCode: string; requestId: string; dueAt: number },
): Promise<void> {
  return deadlines.schedule({
    ...consentKey(timeout.roomCode, timeout.requestId),
    dueAt: timeout.dueAt,
  });
}

export function denialTarget(ctx: HintContext): DenialTarget {
  return {
    io: ctx.io,
    logger: ctx.logger,
    deadlines: ctx.deps.deadlines,
    roomCode: ctx.roomCode,
    logFields: handlerLogContext(ctx.roomCode, ctx.socket),
  };
}

/** Stops the timeout of a request that ended. Never rejects. */
export function cancelConsentTimeout(target: DenialTarget, requestId: string): Promise<void> {
  return cancelDeadline(target, consentKey(target.roomCode, requestId), target.logFields);
}

/** Tells the room a request ended without a hint, and tells the requester it was denied. */
export function announceDenied(
  target: DenialTarget,
  options: { resolution: ResolvedHintRequest; reason: "peer_denied" | "consent_timeout" },
): void {
  const { resolution } = options;
  void cancelConsentTimeout(target, resolution.requestId);
  target.io.to(target.roomCode).emit(SocketEvents.ROOM_SYNC, resolution.sync);
  target.logger.info({
    event: "hint_request_denied",
    ...target.logFields,
    requested_by: resolution.requesterId,
    reason: options.reason,
  });
  if (resolution.requesterSocketId) {
    emitVersioned(target.io.to(resolution.requesterSocketId), SocketEvents.HINT_DENIED, {
      stateVersion: resolution.sync.stateVersion,
      reason: options.reason === "peer_denied" ? "declined" : "expired",
    });
  }
}

/** Deadline handler: denies the request if nobody answered in time. Store errors reject. */
export async function expireConsentRequest(
  deps: RoomDeadlineDeps,
  deadline: Deadline,
): Promise<void> {
  const { roomCode, subject: requestId } = deadline;
  const now = Date.now();
  const expired = await deps.store.update(roomCode, (room) =>
    expireHintRequest(room, { requestId, now }),
  );
  if (!expired || expired.kind === "stale") return;
  if (expired.kind === "not_due") {
    const dueAt = Date.now() + expired.remainingMs;
    await scheduleConsentTimeout(deps.deadlines, { roomCode, requestId, dueAt });
    return;
  }
  const target = { ...deps, roomCode, logFields: roomCodeLogFields(roomCode) };
  announceDenied(target, { resolution: expired.resolution, reason: "consent_timeout" });
}

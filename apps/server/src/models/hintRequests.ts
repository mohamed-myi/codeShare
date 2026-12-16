import type { HintPendingPayload } from "@codeshare/shared";
import type { VersionedRoomState } from "../lib/stateVersion.js";
import type { PendingHintRequestState, Room } from "./Room.js";

// Mutators for the hint consent flow. Each runs inside RoomStore.update, so each is pure apart
// from the room it is given, and ids and times come from the caller.

/** The problem and hint index a request started on. */
export interface HintTarget {
  problemId: string;
  hintIndex: number;
}

export type HintRequestBlockReason =
  | "not_in_room"
  | "cooldown_active"
  | "problem_not_selected"
  | "hint_limit_reached"
  | "execution_in_progress"
  | "hint_request_pending"
  | "hint_streaming_in_progress";

export interface OpenHintRequestOptions {
  socketId: string;
  requestId: string;
  now: number;
  cooldownMs: number;
  consentMs: number;
}

type HintRequestDecision =
  | {
      kind: "rejected";
      reason: HintRequestBlockReason;
      hintsUsed: number;
      hintLimit: number;
      // The pending request, sent back so the caller's client shows it again after the error.
      pendingNotice: HintPendingPayload | null;
    }
  | { kind: "solo"; target: HintTarget }
  | {
      kind: "pending";
      requestId: string;
      requesterId: string;
      approverSocketId: string;
      notice: HintPendingPayload;
      sync: VersionedRoomState;
    };

// `expired` is a past-due request this call resolved, for when its timer was lost.
export type OpenHintRequestResult = HintRequestDecision & { expired?: ResolvedHintRequest };

/** A pending request that a mutator resolved, with what the handler needs to tell clients. */
export interface ResolvedHintRequest {
  requestId: string;
  requesterId: string;
  requesterSocketId: string | null;
  sync: VersionedRoomState;
}

export interface HintResponseOptions {
  socketId: string;
  requestId: string;
  now: number;
}

export type HintResponseRefusal = { kind: "none" } | { kind: "not_allowed" };

/** An answer that approves or denies nothing. */
export type UnresolvedHintResponse =
  | HintResponseRefusal
  // The answer was for another request. `sync` is the current state for the caller.
  | { kind: "mismatch"; sync: VersionedRoomState }
  | { kind: "expired"; resolution: ResolvedHintRequest };

export type ApproveHintRequestResult =
  | UnresolvedHintResponse
  | { kind: "approved"; resolution: ResolvedHintRequest; target: HintTarget | null };

export type DenyHintRequestResult =
  | UnresolvedHintResponse
  | { kind: "denied"; resolution: ResolvedHintRequest };

export type ExpireHintRequestResult =
  | { kind: "stale" }
  | { kind: "not_due"; remainingMs: number }
  | { kind: "expired"; resolution: ResolvedHintRequest };

/** Checks a new hint request and either returns its target or stores it as pending. */
export function openHintRequest(
  room: Room,
  options: OpenHintRequestOptions,
): OpenHintRequestResult {
  const expired = resolvePastDue(room, options.now);
  const decision = decideHintRequest(room, options);
  return expired ? { ...decision, expired } : decision;
}

function decideHintRequest(room: Room, options: OpenHintRequestOptions): HintRequestDecision {
  const requester = room.findBySocketId(options.socketId);
  if (!requester) return rejectRequest(room, options.now, "not_in_room");

  const lastRequestAt = room.lastHintRequestAt[requester.id];
  if (lastRequestAt !== undefined && options.now - lastRequestAt < options.cooldownMs) {
    return rejectRequest(room, options.now, "cooldown_active");
  }
  // Any attempt past the cooldown starts a new window, even one rejected below.
  recordRequestTime(room, requester.id, options.now);

  const problemId = room.problemId;
  if (!problemId) return rejectRequest(room, options.now, "problem_not_selected");
  const reason = requestBlockReason(room);
  if (reason) return rejectRequest(room, options.now, reason);

  const approver = room.users.find(
    (user) => user.connected && user.socketId !== null && user.id !== requester.id,
  );
  if (!approver?.socketId) {
    return { kind: "solo", target: { problemId, hintIndex: room.hintsUsed } };
  }

  room.pendingHintRequest = {
    requestedBy: requester.id,
    requestedAt: new Date(options.now).toISOString(),
    requestId: options.requestId,
    expiresAt: new Date(options.now + options.consentMs).toISOString(),
  };
  return {
    kind: "pending",
    requestId: options.requestId,
    requesterId: requester.id,
    approverSocketId: approver.socketId,
    notice: pendingNotice(room, options.now, { requestId: options.requestId, requester }),
    sync: room.toSyncPayload(),
  };
}

/** Resolves the pending request as approved, or as timed out once it is past its expiry. */
export function approveHintRequest(
  room: Room,
  options: HintResponseOptions,
): ApproveHintRequestResult {
  const checked = checkResponse(room, options);
  if (checked.kind !== "ok") return checked;

  const target = room.problemId ? { problemId: room.problemId, hintIndex: room.hintsUsed } : null;
  return { kind: "approved", resolution: resolvePending(room, checked.pending), target };
}

/** Resolves the pending request as denied, or as timed out once it is past its expiry. */
export function denyHintRequest(room: Room, options: HintResponseOptions): DenyHintRequestResult {
  const checked = checkResponse(room, options);
  if (checked.kind !== "ok") return checked;

  return { kind: "denied", resolution: resolvePending(room, checked.pending) };
}

/** Clears the request only when it is still the pending one and past its expiry. */
export function expireHintRequest(
  room: Room,
  options: { requestId: string; now: number },
): ExpireHintRequestResult {
  const pending = room.pendingHintRequest;
  if (!pending || pending.requestId !== options.requestId) return { kind: "stale" };

  const remainingMs = Date.parse(pending.expiresAt) - options.now;
  if (remainingMs > 0) return { kind: "not_due", remainingMs };

  return { kind: "expired", resolution: resolvePending(room, pending) };
}

/**
 * Cancels the pending request when the disconnecting socket was the requester's or the
 * approver's. Works whether or not the room handler has marked the user disconnected yet.
 */
export function cancelHintRequestOnDisconnect(
  room: Room,
  options: { socketId: string },
): ResolvedHintRequest | null {
  const pending = room.pendingHintRequest;
  if (!pending) return null;

  const remaining = room.users.filter(
    (user) => user.connected && user.socketId !== null && user.socketId !== options.socketId,
  );
  if (remaining.length >= 2) return null;

  return resolvePending(room, pending, options.socketId);
}

function requestBlockReason(room: Room): HintRequestBlockReason | null {
  if (room.hintsUsed >= room.hintLimit) return "hint_limit_reached";
  if (room.isExecutionActive()) return "execution_in_progress";
  if (room.pendingHintRequest !== null) return "hint_request_pending";
  if (room.isHintStreamActive()) return "hint_streaming_in_progress";
  return null;
}

function rejectRequest(
  room: Room,
  now: number,
  reason: HintRequestBlockReason,
): HintRequestDecision {
  return {
    kind: "rejected",
    reason,
    hintsUsed: room.hintsUsed,
    hintLimit: room.hintLimit,
    pendingNotice: reason === "not_in_room" ? null : currentPendingNotice(room, now),
  };
}

function recordRequestTime(room: Room, userId: string, now: number): void {
  const memberIds = new Set(room.users.map((user) => user.id));
  const kept = Object.entries(room.lastHintRequestAt).filter(([id]) => memberIds.has(id));
  room.lastHintRequestAt = { ...Object.fromEntries(kept), [userId]: now };
}

function isPastDue(pending: PendingHintRequestState, now: number): boolean {
  return now >= Date.parse(pending.expiresAt);
}

function resolvePastDue(room: Room, now: number): ResolvedHintRequest | null {
  const pending = room.pendingHintRequest;
  if (!pending || !isPastDue(pending, now)) return null;
  return resolvePending(room, pending);
}

function currentPendingNotice(room: Room, now: number): HintPendingPayload | null {
  const pending = room.pendingHintRequest;
  if (!pending) return null;

  const requester = room.users.find((user) => user.id === pending.requestedBy);
  return requester ? pendingNotice(room, now, { requestId: pending.requestId, requester }) : null;
}

function pendingNotice(
  room: Room,
  now: number,
  options: { requestId: string; requester: { id: string; displayName: string } },
): HintPendingPayload {
  return {
    requestId: options.requestId,
    requestedBy: options.requester.id,
    expiresInMs: room.hintRequestExpiresInMs(now),
    displayName: options.requester.displayName,
    hintsUsed: room.hintsUsed,
    hintLimit: room.hintLimit,
  };
}

/** Checks the responder, then the expiry, then that the answer is for the pending request. */
function checkResponse(
  room: Room,
  options: HintResponseOptions,
): UnresolvedHintResponse | { kind: "ok"; pending: PendingHintRequestState } {
  const pending = room.pendingHintRequest;
  if (!pending) return { kind: "none" };

  const responder = room.findBySocketId(options.socketId);
  if (!responder || responder.id === pending.requestedBy) return { kind: "not_allowed" };
  if (isPastDue(pending, options.now)) {
    return { kind: "expired", resolution: resolvePending(room, pending) };
  }
  if (pending.requestId !== options.requestId) {
    return { kind: "mismatch", sync: room.toSyncPayload() };
  }
  return { kind: "ok", pending };
}

function resolvePending(
  room: Room,
  pending: PendingHintRequestState,
  leavingSocketId: string | null = null,
): ResolvedHintRequest {
  room.pendingHintRequest = null;
  const requester = room.users.find((user) => user.id === pending.requestedBy);
  const isReachable = requester?.connected && requester.socketId !== leavingSocketId;
  return {
    requestId: pending.requestId,
    requesterId: pending.requestedBy,
    requesterSocketId: isReachable ? requester.socketId : null,
    sync: room.toSyncPayload(),
  };
}

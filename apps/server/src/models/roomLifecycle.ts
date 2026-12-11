import type { RoomMode, RoomState, UserRole } from "@codeshare/shared";
import { hexTokensMatch } from "../lib/tokenMatch.js";
import type { Room } from "./Room.js";

// Pure room changes for RoomStore.update. Each one re-checks its preconditions on the room it gets.

type RoomUserRecord = Room["users"][number];

export interface JoinedUser {
  id: string;
  displayName: string;
  role: UserRole;
  reconnectToken: string;
}

export interface JoinView {
  user: JoinedUser;
  mode: RoomMode;
  yjsToken: string;
  sync: RoomState;
}

export type JoinOutcome =
  | ({ kind: "duplicate" | "reconnected" | "joined" } & JoinView)
  | { kind: "full" }
  | { kind: "session_active" };

export interface JoinRequest {
  socketId: string;
  displayName: string;
  // Already checked for format. Null when the client sent none or a malformed one.
  reconnectToken: string | null;
  // Socket ids in the room when the join started. Null when unknown.
  liveSocketIds: readonly string[] | null;
  newUserId: string;
  newReconnectToken: string;
  nowMs: number;
}

/** Joins a socket to the room: same socket again, reconnect by token, or a new user. */
export function applyJoin(room: Room, request: JoinRequest): JoinOutcome {
  const current = room.findBySocketId(request.socketId);
  if (current) {
    return { kind: "duplicate", ...joinView(room, current) };
  }

  const owner = request.reconnectToken ? findTokenOwner(room, request.reconnectToken) : null;
  if (owner) {
    // The replaced token never takes a seat from a connected user: that is a twin of a
    // reconnect that already won.
    const isTaken =
      owner.user.connected &&
      (owner.viaReplacedToken || !isGhost(owner.user, request.liveSocketIds));
    if (isTaken) {
      return { kind: "session_active" };
    }
    return { kind: "reconnected", ...joinView(room, reseat(room, owner.user, request)) };
  }

  if (room.isFull()) {
    return { kind: "full" };
  }
  return { kind: "joined", ...joinView(room, seatNewUser(room, request)) };
}

/** What a socket that already joined is sent again. Null when it hasn't joined. */
export function joinViewForSocket(room: Room, socketId: string): JoinView | null {
  const user = room.findBySocketId(socketId);
  return user ? joinView(room, user) : null;
}

/** Marks the user on this socket as disconnected. Returns null when no connected user has it. */
export function markDisconnected(
  room: Room,
  request: { socketId: string; nowMs: number },
): { userId: string } | null {
  const user = room.findBySocketId(request.socketId);
  if (!user) return null;
  user.connected = false;
  user.socketId = null;
  user.disconnectedAt = request.nowMs;
  return { userId: user.id };
}

export type GraceExpiryOutcome =
  | { kind: "kept" }
  | { kind: "pending"; remainingMs: number }
  | {
      kind: "removed";
      yjsToken: string;
      remainingUsers: number;
      // Only these sockets get the rotated Yjs token.
      connectedSocketIds: string[];
      createdAtMs: number;
      submissionsUsed: number;
    };

/** Removes a user whose grace period ended, if they are still disconnected. */
export function removeExpiredUser(
  room: Room,
  request: { userId: string; nowMs: number },
): GraceExpiryOutcome {
  const user = findUser(room, (candidate) => candidate.id === request.userId);
  if (!user || user.connected || user.socketId !== null) {
    return { kind: "kept" };
  }
  if (user.disconnectedAt === null) {
    // Rooms stored before disconnectedAt existed. The grace period starts now.
    user.disconnectedAt = request.nowMs;
    return { kind: "pending", remainingMs: room.gracePeriodMs };
  }
  const elapsedMs = request.nowMs - user.disconnectedAt;
  if (elapsedMs < room.gracePeriodMs) {
    return { kind: "pending", remainingMs: room.gracePeriodMs - elapsedMs };
  }

  room.users = room.users.filter((candidate) => candidate.id !== request.userId);
  // Rotate even when the room is now empty, so the removed user's token stops working.
  return {
    kind: "removed",
    yjsToken: room.rotateYjsToken(),
    remainingUsers: room.users.length,
    connectedSocketIds: room.users.flatMap((other) =>
      other.connected && other.socketId ? [other.socketId] : [],
    ),
    createdAtMs: room.createdAt.getTime(),
    submissionsUsed: room.submissionsUsed,
  };
}

export type DroppedJoin =
  | { kind: "joined"; userId: string; issuedToken: string }
  | {
      kind: "reconnected";
      userId: string;
      issuedToken: string;
      presentedToken: string;
      nowMs: number;
    };

export type DropRelease = { kind: "removed" } | { kind: "released" } | { kind: "unchanged" };

/**
 * Undoes a join whose socket closed before the client got its token. A new user is removed.
 * A reconnected user is disconnected again and gets back the token the client still holds.
 */
export function releaseDroppedJoin(room: Room, drop: DroppedJoin): DropRelease {
  const user = findUser(room, (candidate) => candidate.id === drop.userId);
  // A different token means a later reconnect took the seat.
  if (!user || user.reconnectToken !== drop.issuedToken) {
    return { kind: "unchanged" };
  }
  if (drop.kind === "joined") {
    room.users = room.users.filter((candidate) => candidate.id !== drop.userId);
    return { kind: "removed" };
  }

  user.connected = false;
  user.socketId = null;
  user.disconnectedAt = drop.nowMs;
  user.reconnectToken = drop.presentedToken;
  user.previousReconnectToken = null;
  return { kind: "released" };
}

export function isEmpty(room: Room): boolean {
  return room.users.length === 0;
}

/** True when nobody is connected and nothing happened in the room for idleTtlMs. */
export function isIdle(room: Room, options: { idleTtlMs: number; nowMs: number }): boolean {
  if (room.connectedUserCount() > 0) return false;
  return options.nowMs - room.lastActivityAt.getTime() >= options.idleTtlMs;
}

function findUser(room: Room, matches: (user: RoomUserRecord) => boolean): RoomUserRecord | null {
  return room.users.find(matches) ?? null;
}

// Connected in the room, but its socket left, as when the disconnect write failed.
function isGhost(user: RoomUserRecord, liveSocketIds: readonly string[] | null): boolean {
  if (liveSocketIds === null || user.socketId === null) return false;
  return !liveSocketIds.includes(user.socketId);
}

/** The user holding this token, or the token their last reconnect replaced. */
function findTokenOwner(
  room: Room,
  token: string,
): { user: RoomUserRecord; viaReplacedToken: boolean } | null {
  const current = findUser(room, (user) => hexTokensMatch(user.reconnectToken, token));
  if (current) return { user: current, viaReplacedToken: false };
  const replaced = findUser(
    room,
    (user) =>
      user.previousReconnectToken !== null && hexTokensMatch(user.previousReconnectToken, token),
  );
  return replaced ? { user: replaced, viaReplacedToken: true } : null;
}

function reseat(room: Room, user: RoomUserRecord, request: JoinRequest): RoomUserRecord {
  user.connected = true;
  user.socketId = request.socketId;
  user.disconnectedAt = null;
  // The client may never get the new token, so the one it sent stays valid while it's away.
  // Sending the new token later replaces this one.
  user.previousReconnectToken = request.reconnectToken;
  user.reconnectToken = request.newReconnectToken;
  room.lastActivityAt = new Date(request.nowMs);
  return user;
}

function seatNewUser(room: Room, request: JoinRequest): RoomUserRecord {
  const user: RoomUserRecord = {
    id: request.newUserId,
    displayName: request.displayName,
    role: chooseRole(room),
    connected: true,
    reconnectToken: request.newReconnectToken,
    socketId: request.socketId,
    disconnectedAt: null,
    previousReconnectToken: null,
  };
  room.users.push(user);
  room.lastActivityAt = new Date(request.nowMs);
  return user;
}

function chooseRole(room: Room): UserRole {
  if (room.mode !== "interview") return "peer";
  const hasInterviewer = room.users.some((user) => user.role === "interviewer");
  return hasInterviewer ? "candidate" : "interviewer";
}

function joinView(room: Room, user: RoomUserRecord): JoinView {
  return {
    user: {
      id: user.id,
      displayName: user.displayName,
      role: user.role,
      reconnectToken: user.reconnectToken,
    },
    mode: room.mode,
    yjsToken: room.yjsToken,
    // The payload shares test cases and the hint request with the room.
    sync: structuredClone(room.toSyncPayload()),
  };
}

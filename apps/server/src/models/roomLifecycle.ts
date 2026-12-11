import type { RoomMode, RoomState, UserRole } from "@codeshare/shared";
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
  | { kind: "full" };

export interface JoinRequest {
  socketId: string;
  displayName: string;
  // Already checked for format. Null when the client sent none or a malformed one.
  reconnectToken: string | null;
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

  const returning = request.reconnectToken
    ? room.findByReconnectToken(request.reconnectToken)
    : null;
  if (returning) {
    returning.connected = true;
    returning.socketId = request.socketId;
    returning.reconnectToken = request.newReconnectToken;
    room.lastActivityAt = new Date(request.nowMs);
    return { kind: "reconnected", ...joinView(room, returning) };
  }

  if (room.isFull()) {
    return { kind: "full" };
  }

  const user: RoomUserRecord = {
    id: request.newUserId,
    displayName: request.displayName,
    role: chooseRole(room),
    connected: true,
    reconnectToken: request.newReconnectToken,
    socketId: request.socketId,
  };
  room.users.push(user);
  room.lastActivityAt = new Date(request.nowMs);
  return { kind: "joined", ...joinView(room, user) };
}

/** What a socket that already joined is sent again. Null when it hasn't joined. */
export function joinViewForSocket(room: Room, socketId: string): JoinView | null {
  const user = room.findBySocketId(socketId);
  return user ? joinView(room, user) : null;
}

/** Marks the user on this socket as disconnected. Returns null when no connected user has it. */
export function markDisconnected(room: Room, socketId: string): { userId: string } | null {
  const user = room.findBySocketId(socketId);
  if (!user) return null;
  user.connected = false;
  user.socketId = null;
  return { userId: user.id };
}

export type GraceExpiryOutcome =
  | { kind: "kept" }
  | {
      kind: "removed";
      yjsToken: string;
      remainingUsers: number;
      createdAtMs: number;
      submissionsUsed: number;
    };

/** Removes a user whose grace period ended, if they are still disconnected. */
export function removeExpiredUser(room: Room, userId: string): GraceExpiryOutcome {
  const user = room.users.find((candidate) => candidate.id === userId);
  if (!user || user.connected || user.socketId !== null) {
    return { kind: "kept" };
  }

  room.users = room.users.filter((candidate) => candidate.id !== userId);
  // Rotate even when the room is now empty, so the removed user's token stops working.
  return {
    kind: "removed",
    yjsToken: room.rotateYjsToken(),
    remainingUsers: room.users.length,
    createdAtMs: room.createdAt.getTime(),
    submissionsUsed: room.submissionsUsed,
  };
}

export function isEmpty(room: Room): boolean {
  return room.users.length === 0;
}

/** True when nobody is connected and nothing happened in the room for idleTtlMs. */
export function isIdle(room: Room, options: { idleTtlMs: number; nowMs: number }): boolean {
  if (room.connectedUserCount() > 0) return false;
  return options.nowMs - room.lastActivityAt.getTime() >= options.idleTtlMs;
}

function chooseRole(room: Room): UserRole {
  if (room.mode !== "interview") return "peer";
  return room.users.length === 0 ? "interviewer" : "candidate";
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

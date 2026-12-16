import type { RoomMode, UserRole } from "@codeshare/shared";
import type { VersionedRoomState } from "../lib/stateVersion.js";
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
  sync: VersionedRoomState;
  // Server only, never sent: which stored AI interviewer state belongs to the room.
  interviewerSessionId: string | null;
  interviewerEndedProblemId: string | null;
}

export type JoinOutcome =
  | ({ kind: "duplicate" | "reconnected" | "joined" } & JoinView)
  | { kind: "full" }
  | { kind: "session_active" }
  // The attempt skipped the join limit and wasn't refused, so it must pass the limit first.
  | { kind: "limit_required" };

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
  // This instance. A seated user is bound to it only while its key outlives this write.
  instanceId: string;
  isBeating: boolean;
  // Instances whose heartbeat is gone. Only their users' seats can move here.
  deadInstanceIds: readonly string[];
  // False for a retry on a held seat: it can only be refused until it passes the limit.
  hasPassedLimit: boolean;
}

// How long the token a reconnect replaced still works.
export const REPLACED_TOKEN_WINDOW_MS = 60_000;

/** Joins a socket to the room: same socket again, reconnect by token, or a new user. */
export function applyJoin(room: Room, request: JoinRequest): JoinOutcome {
  const current = room.findBySocketId(request.socketId);
  if (current) {
    return { kind: "duplicate", ...joinView(room, current) };
  }

  for (const user of room.users) {
    dropStaleReplacedToken(user, request.nowMs);
  }
  const owner = request.reconnectToken ? findTokenOwner(room, request.reconnectToken) : null;
  if (owner) {
    // The replaced token never takes a seat from a connected user: that is a twin of a
    // reconnect that already won.
    const isTaken =
      owner.user.connected && (owner.viaReplacedToken || !isSeatFree(owner.user, request));
    if (isTaken) {
      return { kind: "session_active" };
    }
  }
  if (!request.hasPassedLimit) {
    return { kind: "limit_required" };
  }

  if (owner) {
    return { kind: "reconnected", ...joinView(room, reseat(room, owner, request)) };
  }
  if (room.isFull()) {
    return { kind: "full" };
  }
  return { kind: "joined", ...joinView(room, seatNewUser(room, request)) };
}

/** True when the token is a connected user's current one, so only a real token holder gets here. */
export function isConnectedUsersToken(room: Room, token: string | null): boolean {
  if (!token) return false;
  return room.users.some((user) => user.connected && hexTokensMatch(user.reconnectToken, token));
}

/** What a socket that already joined is sent again. Null when it hasn't joined. */
export function joinViewForSocket(room: Room, socketId: string): JoinView | null {
  const user = room.findBySocketId(socketId);
  return user ? joinView(room, user) : null;
}

/** A user who left their seat, and when their grace period ends on the caller's clock. */
export interface ReleasedUser {
  userId: string;
  graceEndsAtMs: number;
}

/** Marks the user on this socket as disconnected. Returns null when no connected user has it. */
export function markDisconnected(
  room: Room,
  request: { socketId: string; nowMs: number },
): ReleasedUser | null {
  const user = room.findBySocketId(request.socketId);
  if (!user) return null;
  user.connected = false;
  user.socketId = null;
  user.connectedInstanceId = null;
  user.disconnectedAt = request.nowMs;
  dropStaleReplacedToken(user, request.nowMs);
  return { userId: user.id, graceEndsAtMs: request.nowMs + room.gracePeriodMs };
}

/** A user the others are told has left the room. */
export interface DepartedUser {
  userId: string;
  displayName: string;
}

export interface LeavingUserRemoval {
  departed: DepartedUser;
  yjsToken: string;
  // Only these sockets get the rotated Yjs token.
  connectedSocketIds: string[];
  remainingUsers: number;
}

/**
 * Leave room: removes the user on this socket at once and rotates the Yjs token, so their token
 * stops working. The room stays, and its idle time starts at the leave. Null when no user has
 * the socket.
 */
export function removeLeavingUser(
  room: Room,
  request: { socketId: string; nowMs: number },
): LeavingUserRemoval | null {
  const user = room.findBySocketId(request.socketId);
  if (!user) return null;
  room.users = room.users.filter((candidate) => candidate.id !== user.id);
  room.lastActivityAt = new Date(request.nowMs);
  return {
    departed: { userId: user.id, displayName: user.displayName },
    yjsToken: room.rotateYjsToken(),
    connectedSocketIds: connectedSocketIds(room),
    remainingUsers: room.users.length,
  };
}

function connectedSocketIds(room: Room): string[] {
  return room.users.flatMap((other) => (other.connected && other.socketId ? [other.socketId] : []));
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
      // Null for a user an older release marked as left: the others were already told.
      departed: DepartedUser | null;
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
  // hasLeft is only set by older releases, which kept the seat after Leave room.
  const departed = user.hasLeft ? null : { userId: user.id, displayName: user.displayName };
  // Rotate even when the room is now empty, so the removed user's token stops working.
  return {
    kind: "removed",
    yjsToken: room.rotateYjsToken(),
    remainingUsers: room.users.length,
    connectedSocketIds: connectedSocketIds(room),
    createdAtMs: room.createdAt.getTime(),
    submissionsUsed: room.submissionsUsed,
    departed,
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

export type DropRelease =
  | { kind: "removed" }
  | { kind: "released"; graceEndsAtMs: number }
  | { kind: "unchanged" };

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
  user.connectedInstanceId = null;
  user.disconnectedAt = drop.nowMs;
  user.reconnectToken = drop.presentedToken;
  clearReplacedToken(user);
  return { kind: "released", graceEndsAtMs: drop.nowMs + room.gracePeriodMs };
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

// A connected seat is free when its instance died, or here when its socket left.
function isSeatFree(user: RoomUserRecord, request: JoinRequest): boolean {
  const owner = user.connectedInstanceId;
  if (owner !== null && owner !== request.instanceId) {
    // "alive" and "unknown" keep the seat: a wrong takeover would split a live session.
    return request.deadInstanceIds.includes(owner);
  }
  return isGhost(user, request.liveSocketIds);
}

// Connected in the room, but its socket left, as when the disconnect write failed.
function isGhost(user: RoomUserRecord, liveSocketIds: readonly string[] | null): boolean {
  if (liveSocketIds === null || user.socketId === null) return false;
  return !liveSocketIds.includes(user.socketId);
}

interface TokenOwner {
  user: RoomUserRecord;
  viaReplacedToken: boolean;
}

/** The user holding this token, or the token their last reconnect replaced. */
function findTokenOwner(room: Room, token: string): TokenOwner | null {
  const current = findUser(room, (user) => hexTokensMatch(user.reconnectToken, token));
  if (current) return { user: current, viaReplacedToken: false };
  const replaced = findUser(
    room,
    (user) =>
      user.previousReconnectToken !== null && hexTokensMatch(user.previousReconnectToken, token),
  );
  return replaced ? { user: replaced, viaReplacedToken: true } : null;
}

function reseat(room: Room, owner: TokenOwner, request: JoinRequest): RoomUserRecord {
  const { user } = owner;
  user.connected = true;
  user.socketId = request.socketId;
  user.connectedInstanceId = boundInstance(request);
  user.disconnectedAt = null;
  user.hasLeft = false;
  if (owner.viaReplacedToken) {
    // Works only once.
    clearReplacedToken(user);
  } else {
    user.previousReconnectToken = user.reconnectToken;
    user.previousTokenRotatedAt = request.nowMs;
  }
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
    previousTokenRotatedAt: null,
    connectedInstanceId: boundInstance(request),
    hasLeft: false,
  };
  room.users.push(user);
  room.lastActivityAt = new Date(request.nowMs);
  return user;
}

// Null until a beat lands, so peers never judge the user by a key that may not exist.
function boundInstance(request: JoinRequest): string | null {
  return request.isBeating ? request.instanceId : null;
}

function dropStaleReplacedToken(user: RoomUserRecord, nowMs: number): void {
  const rotatedAt = user.previousTokenRotatedAt;
  const isFresh = rotatedAt !== null && nowMs - rotatedAt < REPLACED_TOKEN_WINDOW_MS;
  const hasReplacedToken = user.previousReconnectToken !== null || rotatedAt !== null;
  if (hasReplacedToken && !isFresh) {
    clearReplacedToken(user);
  }
}

function clearReplacedToken(user: RoomUserRecord): void {
  user.previousReconnectToken = null;
  user.previousTokenRotatedAt = null;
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
    interviewerSessionId: room.interviewerSessionId,
    interviewerEndedProblemId: room.interviewerEndedProblemId,
  };
}

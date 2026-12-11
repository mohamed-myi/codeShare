import { z } from "zod";
import type { ReleasedUser } from "./roomLifecycle.js";

/** Id of one server process. Also part of a Redis key, so no glob or separator characters. */
export const instanceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** The part of a room user that says where its socket lives. */
export interface ConnectionOwner {
  connected: boolean;
  /** Instance that holds the user's socket; null when unknown or disconnected. */
  connectedInstanceId: string | null;
}

/** What a heartbeat read says about an instance. "unknown" when the reader can't trust it. */
export type InstanceLiveness = "alive" | "dead" | "unknown";

/** This process, as the room code sees it. */
export interface InstanceIdentity {
  readonly id: string;
  /** Readiness: false until a beat lands, and again once the last one is nearly a TTL old. */
  isBeating(): boolean;
  /** True while this instance's key surely outlives a room write that starts now. */
  canBindUsers(): boolean;
  /** Liveness of another instance, from its heartbeat key. */
  liveness(instanceId: string): Promise<InstanceLiveness>;
}

/** A server with no peers: always bound, and no other instance to judge. */
export function soloInstance(id: string): InstanceIdentity {
  return { id, isBeating: () => true, canBindUsers: () => true, liveness: async () => "unknown" };
}

export interface StalenessCheck {
  /** Instance making the check. It knows its own sockets, so its users are never stale. */
  selfInstanceId: string;
  /** Liveness of `connectedInstanceId`, read from its heartbeat key. */
  ownerLiveness: InstanceLiveness;
}

/**
 * True when a user is marked connected but its socket's instance has died, so nothing
 * will ever mark it disconnected. An unknown owner (null) is never stale: there is
 * nothing to check it against.
 */
export function isConnectedFlagStale(user: ConnectionOwner, check: StalenessCheck): boolean {
  if (!user.connected || user.connectedInstanceId === null) return false;
  if (user.connectedInstanceId === check.selfInstanceId) return false;
  // "unknown" waits for a later check; a wrong "stale" would disconnect a live user.
  return check.ownerLiveness === "dead";
}

/** The part of a room this file changes. */
interface InstanceHeldRoom {
  users: Array<
    ConnectionOwner & { id: string; socketId: string | null; disconnectedAt: number | null }
  >;
  lastActivityAt: Date;
  gracePeriodMs: number;
}

/** A connected seat as a snapshot saw it. */
export interface HeldSeat {
  userId: string;
  socketId: string;
  instanceId: string;
}

/** A released seat, with the socket that held it so the notice can skip that socket. */
export interface ReleasedSeat extends ReleasedUser {
  socketId: string;
}

/** The connected seats these instances hold. Read from a snapshot before the release. */
export function heldSeats(room: InstanceHeldRoom, instanceIds: readonly string[]): HeldSeat[] {
  return room.users.flatMap((user) => {
    const owner = user.connectedInstanceId;
    if (!user.connected || owner === null || user.socketId === null) return [];
    return instanceIds.includes(owner)
      ? [{ userId: user.id, socketId: user.socketId, instanceId: owner }]
      : [];
  });
}

/**
 * Marks these seats disconnected if the same socket and instance still hold each one.
 * A seat taken back since the snapshot stays. Pure and safe to rerun.
 */
export function releaseInstanceUsers(
  room: InstanceHeldRoom,
  request: { seats: readonly HeldSeat[]; nowMs: number },
): ReleasedSeat[] {
  const released: ReleasedSeat[] = [];
  for (const user of room.users) {
    const seat = request.seats.find((candidate) => candidate.userId === user.id);
    if (!seat || !user.connected) continue;
    if (user.socketId !== seat.socketId || user.connectedInstanceId !== seat.instanceId) continue;
    user.connected = false;
    user.socketId = null;
    user.connectedInstanceId = null;
    user.disconnectedAt = request.nowMs;
    released.push({
      userId: user.id,
      graceEndsAtMs: request.nowMs + room.gracePeriodMs,
      socketId: seat.socketId,
    });
  }
  // Gives the released users the idle time to come back before the room can go.
  if (released.length > 0) room.lastActivityAt = new Date(request.nowMs);
  return released;
}

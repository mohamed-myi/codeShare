import { type RoomState, roomStateOrderSchema } from "@codeshare/shared";

/** The last full room state a client applied, by room incarnation and store version. */
export interface AppliedRoomSync {
  roomCode: string;
  createdAt: string;
  // Null until a state from this room incarnation carried a version.
  stateVersion: number | null;
}

/** The sync's version. Undefined when it is absent or invalid, so the sync applies unordered. */
export function stateVersionOf(sync: RoomState): number | undefined {
  return roomStateOrderSchema.safeParse(sync).data?.stateVersion;
}

/** True when `sync` is from the same room incarnation and older than the applied state. */
export function isOlderRoomSync(applied: AppliedRoomSync | null, sync: RoomState): boolean {
  const version = stateVersionOf(sync);
  if (!applied || applied.stateVersion === null || version === undefined) return false;
  return isSameIncarnation(applied, sync) && version < applied.stateVersion;
}

/** What to keep after applying `sync`. A sync without a version keeps its incarnation's. */
export function appliedRoomSyncAfter(
  applied: AppliedRoomSync | null,
  sync: RoomState,
): AppliedRoomSync {
  const kept = applied && isSameIncarnation(applied, sync) ? applied.stateVersion : null;
  return {
    roomCode: sync.roomCode,
    createdAt: sync.createdAt,
    stateVersion: stateVersionOf(sync) ?? kept,
  };
}

// A room created again with the same code starts its versions over.
function isSameIncarnation(applied: AppliedRoomSync, sync: RoomState): boolean {
  return applied.roomCode === sync.roomCode && applied.createdAt === sync.createdAt;
}

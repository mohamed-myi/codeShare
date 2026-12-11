import { type RoomState, roomStateOrderSchema, stateVersionSchema } from "@codeshare/shared";

/** Fields a late single-field event could set back to an older value. */
export type OrderedFields = "problem" | "hint" | "interviewer";

const ALL_FIELDS: readonly OrderedFields[] = ["problem", "hint", "interviewer"];

interface Incarnation {
  roomCode: string;
  createdAt: string;
}

/** The store versions applied for 1 room incarnation, from full states and single-field events. */
export interface RoomStateOrder {
  /** Starts over for this user's own join, from the join's version. */
  restart: (join: unknown) => void;
  /** Records a full state. Returns false when it's older than any state applied. */
  acceptSync: (sync: RoomState) => boolean;
  /** Records an event that sets `fields`. Returns true when those fields hold a newer version. */
  recordPartial: (payload: unknown, fields?: readonly OrderedFields[]) => boolean;
  highestVersion: () => number | null;
}

/** A payload's valid version. Undefined means the event applies unordered. */
export function stateVersionOf(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null || !("stateVersion" in payload)) {
    return undefined;
  }
  return stateVersionSchema.safeParse(payload.stateVersion).data;
}

export function createRoomStateOrder(): RoomStateOrder {
  let incarnation: Incarnation | null = null;
  let highest: number | null = null;
  let fieldVersions: Partial<Record<OrderedFields, number>> = {};

  const forget = () => {
    highest = null;
    fieldVersions = {};
  };
  const raise = (version: number, fields: readonly OrderedFields[]) => {
    highest = Math.max(highest ?? version, version);
    for (const field of fields) {
      fieldVersions[field] = Math.max(fieldVersions[field] ?? version, version);
    }
  };
  const newestOf = (fields: readonly OrderedFields[]) =>
    Math.max(...fields.map((field) => fieldVersions[field] ?? -1));

  return {
    restart: (join) => {
      incarnation = null;
      forget();
      const version = stateVersionOf(join);
      if (version !== undefined) raise(version, []);
    },
    acceptSync: (sync) => {
      const order = roomStateOrderSchema.safeParse(sync).data;
      if (!order) return true;
      // A room created again with the same code starts its versions over.
      if (incarnation && !isSameIncarnation(incarnation, order)) forget();
      incarnation = { roomCode: order.roomCode, createdAt: order.createdAt };
      if (order.stateVersion === undefined) return true;
      if (highest !== null && order.stateVersion < highest) return false;
      raise(order.stateVersion, ALL_FIELDS);
      return true;
    },
    recordPartial: (payload, fields = []) => {
      const version = stateVersionOf(payload);
      if (version === undefined) return false;
      if (version < newestOf(fields)) return true;
      raise(version, fields);
      return false;
    },
    highestVersion: () => highest,
  };
}

function isSameIncarnation(a: Incarnation, b: Incarnation): boolean {
  return a.roomCode === b.roomCode && a.createdAt === b.createdAt;
}

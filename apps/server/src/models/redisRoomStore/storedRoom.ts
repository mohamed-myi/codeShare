import { z } from "zod";
import { Room } from "../Room.js";
import { ROOM_SCHEMA_VERSION, serializedRoomSchema } from "../roomSerialization.js";
import { RoomStateInvalidError } from "../roomStoreErrors.js";

/** Damage no release writes. Such a value is deleted. */
export type DamagedRoomReason =
  | "wrong_type"
  | "missing_field"
  | "invalid_version"
  | "invalid_schema_version"
  | "invalid_json";

/** JSON this release can't accept, possibly written by another release. Such a value is kept. */
export type RejectedRoomReason = "invalid_room" | "code_mismatch" | "version_mismatch";

/** A value exactly as Redis returned it, with '' for a missing field. */
export interface RawRoomValue {
  type: string;
  version: string;
  schemaVersion: string;
  data: string;
}

export type DecodedRoom =
  | { kind: "missing" }
  | { kind: "room"; room: Room; version: number }
  | { kind: "damaged"; reason: DamagedRoomReason; raw: RawRoomValue }
  | { kind: "rejected"; reason: RejectedRoomReason; issuePaths: string[]; dataBytes: number }
  | { kind: "too_new"; schemaVersion: number };

const nullableField = z.string().nullable();
const readReplySchema = z.union([
  z.tuple([z.literal("hash"), nullableField, nullableField, nullableField]),
  z.tuple([z.string()]),
]);
const versionSchema = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const schemaVersionSchema = z.string().regex(/^[1-9]\d{0,5}$/);

/** Parses a READ_ROOM reply. Returns undefined when the reply itself has the wrong shape. */
export function decodeRoomReply(code: string, reply: unknown): DecodedRoom | undefined {
  const parsed = readReplySchema.safeParse(reply);
  if (!parsed.success) return undefined;
  const [type, version = null, schemaVersion = null, data = null] = parsed.data;
  if (type === "none") return { kind: "missing" };

  const raw: RawRoomValue = {
    type,
    version: version ?? "",
    schemaVersion: schemaVersion ?? "",
    data: data ?? "",
  };
  const damaged = (reason: DamagedRoomReason): DecodedRoom => ({ kind: "damaged", reason, raw });
  if (type !== "hash") return damaged("wrong_type");
  // Checked first: a newer layout may lack fields or use values this release can't read.
  const newer = newerSchemaVersion(schemaVersion);
  if (newer !== undefined) return { kind: "too_new", schemaVersion: newer };
  if (version === null || schemaVersion === null || data === null) return damaged("missing_field");
  if (!versionSchema.safeParse(version).success) return damaged("invalid_version");
  if (!schemaVersionSchema.safeParse(schemaVersion).success) {
    return damaged("invalid_schema_version");
  }
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return damaged("invalid_json");
  }
  return decodeRoomJson({
    code,
    version: Number(version),
    json,
    dataBytes: Buffer.byteLength(data),
  });
}

function newerSchemaVersion(schemaVersion: string | null): number | undefined {
  if (schemaVersion === null || !schemaVersionSchema.safeParse(schemaVersion).success) {
    return undefined;
  }
  const parsed = Number(schemaVersion);
  return parsed > ROOM_SCHEMA_VERSION ? parsed : undefined;
}

function decodeRoomJson(input: {
  code: string;
  version: number;
  json: unknown;
  dataBytes: number;
}): DecodedRoom {
  const rejected = (reason: RejectedRoomReason, issuePaths: string[] = []): DecodedRoom => ({
    kind: "rejected",
    reason,
    issuePaths,
    dataBytes: input.dataBytes,
  });
  let room: Room;
  try {
    room = Room.fromJSON(input.json);
  } catch (error) {
    if (error instanceof z.ZodError) return rejected("invalid_room", issuePathsOf(error));
    throw error;
  }
  if (room.roomCode !== input.code) return rejected("code_mismatch");
  if (room.version !== input.version) return rejected("version_mismatch");
  return { kind: "room", room, version: input.version };
}

/** Serializes a room, refusing state that a later read would reject. */
export function encodeRoom(room: Room): string {
  const json = room.toJSON();
  const checked = serializedRoomSchema.safeParse(json);
  if (!checked.success) throw new RoomStateInvalidError(issuePathsOf(checked.error));
  return JSON.stringify(json);
}

// Paths only: issue messages and inputs can hold room secrets.
function issuePathsOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => issue.path.join(".") || "(root)");
}

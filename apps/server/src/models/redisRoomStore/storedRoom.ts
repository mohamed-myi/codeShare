import { z } from "zod";
import { Room } from "../Room.js";
import { serializedRoomSchema } from "../roomSerialization.js";
import { RoomStateInvalidError } from "../roomStoreErrors.js";

export type InvalidRoomReason =
  | "wrong_type"
  | "missing_field"
  | "invalid_version"
  | "invalid_json"
  | "invalid_room"
  | "code_mismatch"
  | "version_mismatch";

/** A value exactly as Redis returned it, with '' for a missing field. */
export interface RawRoomValue {
  type: string;
  version: string;
  data: string;
}

export type DecodedRoom =
  | { kind: "missing" }
  | { kind: "room"; room: Room; version: number }
  | { kind: "invalid"; reason: InvalidRoomReason; issuePaths: string[]; raw: RawRoomValue };

const readReplySchema = z.union([
  z.tuple([z.literal("hash"), z.string().nullable(), z.string().nullable()]),
  z.tuple([z.string()]),
]);
const versionSchema = z.string().regex(/^(0|[1-9]\d{0,14})$/);

/** Parses a READ_ROOM reply. Returns undefined when the reply itself has the wrong shape. */
export function decodeRoomReply(code: string, reply: unknown): DecodedRoom | undefined {
  const parsed = readReplySchema.safeParse(reply);
  if (!parsed.success) return undefined;
  const [type, version = null, data = null] = parsed.data;
  if (type === "none") return { kind: "missing" };

  const raw: RawRoomValue = { type, version: version ?? "", data: data ?? "" };
  const invalid = (reason: InvalidRoomReason, issuePaths: string[] = []): DecodedRoom => ({
    kind: "invalid",
    reason,
    issuePaths,
    raw,
  });
  if (type !== "hash") return invalid("wrong_type");
  if (version === null || data === null) return invalid("missing_field");
  if (!versionSchema.safeParse(version).success) return invalid("invalid_version");
  return decodeRoomData(code, Number(version), data, invalid);
}

function decodeRoomData(
  code: string,
  version: number,
  data: string,
  invalid: (reason: InvalidRoomReason, issuePaths?: string[]) => DecodedRoom,
): DecodedRoom {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return invalid("invalid_json");
  }
  let room: Room;
  try {
    room = Room.fromJSON(json);
  } catch (error) {
    if (error instanceof z.ZodError) return invalid("invalid_room", issuePathsOf(error));
    throw error;
  }
  if (room.roomCode !== code) return invalid("code_mismatch");
  if (room.version !== version) return invalid("version_mismatch");
  return { kind: "room", room, version };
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

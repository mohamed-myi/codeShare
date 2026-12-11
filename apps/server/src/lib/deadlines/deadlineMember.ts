import { roomCodeSchema } from "@codeshare/shared";
import { z } from "zod";
import { type DeadlineKey, deadlineKindSchema, deadlineSubjectSchema } from "./deadline.js";

export type MemberDecodeResult =
  | { ok: true; key: DeadlineKey }
  /** Well formed, but from a version that knows more kinds. Keep it for that version. */
  | { ok: false; reason: "unknown_kind"; kind: string }
  | { ok: false; reason: "invalid_json" | "invalid_shape" | "not_canonical" };

/** Every kind, known or not, must match this, or its members are dropped as malformed. */
export const DEADLINE_KIND_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

const memberSchema = z.tuple([deadlineKindSchema, roomCodeSchema, deadlineSubjectSchema]);
const anyKindMemberSchema = z.tuple([
  z.string().regex(DEADLINE_KIND_PATTERN),
  roomCodeSchema,
  deadlineSubjectSchema,
]);

/** The sorted set of every deadline, scored by due time. */
export function deadlinesKey(keyPrefix: string): string {
  return `${keyPrefix}deadlines`;
}

/** Original due time and claim count of each member. */
export function deadlineMetaKey(keyPrefix: string): string {
  return `${keyPrefix}deadlines:meta`;
}

/** The members of one room's deadlines, so a destroyed room can cancel them all. */
export function roomDeadlinesKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}deadlines:room:${roomCode}`;
}

/** Script KEYS: the sorted set, the meta hash, and the room set when a room is given. */
export function deadlineScriptKeys(keyPrefix: string, roomCode?: string): string[] {
  const keys = [deadlinesKey(keyPrefix), deadlineMetaKey(keyPrefix)];
  return roomCode === undefined ? keys : [...keys, roomDeadlinesKey(keyPrefix, roomCode)];
}

/** The same key always gives the same string, so it can be a set member. */
export function encodeDeadlineMember(key: DeadlineKey): string {
  return JSON.stringify([key.kind, key.roomCode, key.subject]);
}

export function decodeDeadlineMember(member: string): MemberDecodeResult {
  let value: unknown;
  try {
    value = JSON.parse(member);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const parsed = anyKindMemberSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: "invalid_shape" };
  // The room index key comes from the decoded key, so only exact encodings match it.
  if (JSON.stringify(parsed.data) !== member) return { ok: false, reason: "not_canonical" };
  const known = memberSchema.safeParse(parsed.data);
  if (!known.success) return { ok: false, reason: "unknown_kind", kind: parsed.data[0] };
  const [kind, roomCode, subject] = known.data;
  return { ok: true, key: { kind, roomCode, subject } };
}

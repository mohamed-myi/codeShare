import { roomCodeSchema } from "@codeshare/shared";
import { z } from "zod";
import { type DeadlineKey, deadlineKindSchema, deadlineSubjectSchema } from "./deadline.js";

export type MemberDecodeResult =
  | { ok: true; key: DeadlineKey }
  | { ok: false; reason: "invalid_json" | "invalid_shape" | "not_canonical" };

const memberSchema = z.tuple([deadlineKindSchema, roomCodeSchema, deadlineSubjectSchema]);

/** The sorted set of every deadline, scored by due time. */
export function deadlinesKey(keyPrefix: string): string {
  return `${keyPrefix}deadlines`;
}

/** The members of one room's deadlines, so a destroyed room can cancel them all. */
export function roomDeadlinesKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}deadlines:room:${roomCode}`;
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
  const parsed = memberSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: "invalid_shape" };
  const [kind, roomCode, subject] = parsed.data;
  const key: DeadlineKey = { kind, roomCode, subject };
  // The room index key comes from the decoded key, so only exact encodings match it.
  if (encodeDeadlineMember(key) !== member) return { ok: false, reason: "not_canonical" };
  return { ok: true, key };
}

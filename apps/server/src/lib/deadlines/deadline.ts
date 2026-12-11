import { roomCodeSchema } from "@codeshare/shared";
import { z } from "zod";

/** Add a kind here when a new room event needs a deadline. */
export const deadlineKindSchema = z.enum([
  "grace_expiry",
  "hint_consent_timeout",
  "room_idle_check",
]);
export type DeadlineKind = z.infer<typeof deadlineKindSchema>;

export interface Deadline {
  kind: DeadlineKind;
  roomCode: string;
  /** User id or request id. Use a fixed value such as "room" when the room is the subject. */
  subject: string;
  /** Epoch milliseconds on the caller's clock. */
  dueAt: number;
}

export type DeadlineKey = Pick<Deadline, "kind" | "roomCode" | "subject">;
export type DeadlineHandler = (deadline: Deadline) => Promise<void>;

export const deadlineSubjectSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

export const deadlineKeySchema = z.object({
  kind: deadlineKindSchema,
  roomCode: roomCodeSchema,
  subject: deadlineSubjectSchema,
}) satisfies z.ZodType<DeadlineKey>;

export const deadlineSchema = deadlineKeySchema.extend({
  dueAt: z.number().int().nonnegative(),
}) satisfies z.ZodType<Deadline>;

/**
 * Fires room deadlines, such as the end of a disconnect grace period.
 *
 * Delivery is at least once. A deadline can fire late or more than once: after a handler
 * failure, when two instances race, or when an instance dies after it took a deadline.
 * Handlers must be idempotent: re-check the stored state inside `store.update` and do
 * nothing when the deadline no longer applies.
 *
 * - `schedule` replaces an earlier deadline with the same kind, room code and subject.
 *   The Redis version turns `dueAt` into a delay from the instance clock and adds it to the
 *   Redis clock, so clock skew between instances doesn't move the due time.
 * - `cancel` and `cancelRoom` are idempotent. A handler already running isn't stopped.
 * - `start` can be called once. Deadlines due before it fire after it.
 * - `stop` stops taking deadlines, then waits for running handlers up to a time bound.
 *   Nothing fires on this instance after it resolves.
 * - The handler receives the due time it was scheduled for, also on a retry.
 *   In the Redis version it is on the Redis clock.
 * - A handler that resolves completes the deadline. A handler that rejects is retried with
 *   capped backoff and never dropped; repeated failures log at error level.
 * - A handler that runs longer than the handler timeout loses its slot. Its deadline is
 *   retried (in Redis, after the visibility timeout) while the first run may still be going.
 *   Handlers must be safe when 2 runs of one deadline overlap.
 *
 * Rules for callers:
 * - Start the scheduler only in a release where every kind has a handler.
 * - A handler that can't act must throw. A resolved handler deletes the deadline.
 * - Add a new kind to the enum one release before anything schedules it. Older instances
 *   leave a deadline of an unknown kind for newer ones.
 * - Compute `dueAt` from the calling instance's clock at call time.
 * - A handler whose re-check says "not due yet" must schedule the deadline again or throw.
 */
export interface DeadlineScheduler {
  schedule(deadline: Deadline): Promise<void>;
  cancel(key: DeadlineKey): Promise<void>;
  cancelRoom(roomCode: string): Promise<void>;
  start(handler: DeadlineHandler): void;
  stop(): Promise<void>;
}

export class DeadlineSchedulerStateError extends Error {
  override readonly name = "DeadlineSchedulerStateError";
}

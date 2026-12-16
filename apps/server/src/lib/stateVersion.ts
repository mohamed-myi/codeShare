import {
  type ExecutionRenewedPayload,
  type ExecutionStartedPayload,
  type HintDeniedPayload,
  type HintDonePayload,
  type HintPendingPayload,
  type InterviewEndedPayload,
  type InterviewerHistoryPayload,
  type InterviewTargetChangedPayload,
  type ProblemLoadedPayload,
  type RoomState,
  SocketEvents,
  type SolutionRevealedPayload,
  type StateVersioned,
  type TestCaseAddedPayload,
  type UserDepartedPayload,
  type UserJoinedPayload,
  type UserLeftPayload,
  type YjsTokenRotatedPayload,
} from "@codeshare/shared";
import type { Room } from "../models/Room.js";

/** A mutator's value with the store version its update commits. */
export interface Committed<T> {
  value: T;
  stateVersion: number;
}

/** A full room state. `Room.toSyncPayload()` always sets the version. */
export type VersionedRoomState = RoomState & { stateVersion: number };

/**
 * Wraps a mutator so the update also returns the version it commits. Works with any update,
 * since the room given to a mutator already has the version it is saved with.
 */
export function committed<T>(mutate: (room: Room) => T): (room: Room) => Committed<T> {
  return (room) => ({ value: mutate(room), stateVersion: room.version });
}

/** Events sent only after a room commit or read, so each must carry the version. */
interface VersionedEventPayloads {
  [SocketEvents.USER_JOINED]: UserJoinedPayload;
  [SocketEvents.USER_LEFT]: UserLeftPayload;
  [SocketEvents.USER_DEPARTED]: UserDepartedPayload;
  [SocketEvents.YJS_TOKEN_ROTATED]: YjsTokenRotatedPayload;
  [SocketEvents.PROBLEM_LOADED]: ProblemLoadedPayload;
  [SocketEvents.EXECUTION_STARTED]: ExecutionStartedPayload;
  [SocketEvents.EXECUTION_RENEWED]: ExecutionRenewedPayload;
  [SocketEvents.HINT_PENDING]: HintPendingPayload;
  [SocketEvents.HINT_DENIED]: HintDeniedPayload;
  [SocketEvents.HINT_DONE]: HintDonePayload;
  [SocketEvents.TESTCASE_ADDED]: TestCaseAddedPayload;
  [SocketEvents.SOLUTION_REVEALED]: SolutionRevealedPayload;
  [SocketEvents.INTERVIEW_ENDED]: InterviewEndedPayload;
  [SocketEvents.INTERVIEW_TARGET_CHANGED]: InterviewTargetChangedPayload;
  [SocketEvents.INTERVIEWER_HISTORY]: InterviewerHistoryPayload;
}

export type VersionedEvent = keyof VersionedEventPayloads;

// A record, so a new event in the map doesn't compile until it's listed here too.
const VERSIONED_EVENT_SET: Record<VersionedEvent, true> = {
  [SocketEvents.USER_JOINED]: true,
  [SocketEvents.USER_LEFT]: true,
  [SocketEvents.USER_DEPARTED]: true,
  [SocketEvents.YJS_TOKEN_ROTATED]: true,
  [SocketEvents.PROBLEM_LOADED]: true,
  [SocketEvents.EXECUTION_STARTED]: true,
  [SocketEvents.EXECUTION_RENEWED]: true,
  [SocketEvents.HINT_PENDING]: true,
  [SocketEvents.HINT_DENIED]: true,
  [SocketEvents.HINT_DONE]: true,
  [SocketEvents.TESTCASE_ADDED]: true,
  [SocketEvents.SOLUTION_REVEALED]: true,
  [SocketEvents.INTERVIEW_ENDED]: true,
  [SocketEvents.INTERVIEW_TARGET_CHANGED]: true,
  [SocketEvents.INTERVIEWER_HISTORY]: true,
};

/** Sent only through `emitVersioned`; a test fails on any other emit of them. */
export const VERSIONED_EVENTS = Object.keys(VERSIONED_EVENT_SET) as VersionedEvent[];

interface EventTarget {
  emit(event: string, payload: unknown): unknown;
}

/** Sends an event that must carry its version. Leaving the version out doesn't compile. */
export function emitVersioned<E extends VersionedEvent>(
  target: EventTarget,
  event: E,
  payload: VersionedEventPayloads[E] & { stateVersion: number },
): void {
  target.emit(event, payload);
}

/** Adds the version of the commit an event may follow. Undefined means it followed none. */
export function withStateVersion<P extends object>(
  payload: P,
  stateVersion: number | undefined,
): P & StateVersioned {
  return stateVersion === undefined ? payload : { ...payload, stateVersion };
}

import type { InterviewerStatePayload } from "@codeshare/shared";
import type { VersionedRoomState } from "../../lib/stateVersion.js";
import type { PendingScorecard, Room } from "../../models/Room.js";

/** Sent to a client that messages or ends an interview after its session ended. */
export const INTERVIEWER_ENDED =
  "This interview has ended. Pick another problem to start a new one.";

/** Sent in an interview room after its end, when the AI interviewer can't start again. */
export const INTERVIEW_OVER = "The interview has ended.";

/** An interview room whose timer was stopped by End. */
export function isInterviewOver(room: Room): boolean {
  return room.mode === "interview" && room.interviewEndedAt !== null;
}

// Mutators for store.update: synchronous and pure, and they return copies, not room parts.

export interface EnableResult {
  sync: VersionedRoomState;
  /** The running session, or null when the last one ended and none started since. */
  sessionId: string | null;
}

export interface DisableResult {
  sync: VersionedRoomState;
  interventionsUsed: number;
}

export interface InterventionLimits {
  now: number;
  maxInterventions: number;
  cooldownMs: number;
  bypassCooldown: boolean;
}

export interface InterventionReservation {
  reserved: boolean;
  used: number;
  lastAt: number | null;
}

export interface ScorecardRequest {
  limit: number;
  trigger: PendingScorecard["trigger"];
  // Real time, since the room sync checks it against real time.
  now: number;
  id: string;
}

export interface ScorecardReservation {
  reserved: boolean;
  used: number;
}

/** Turns the interviewer on with a new session; keeps the session when it is already on. */
export function enableInterviewerOn(room: Room, newSessionId: string): EnableResult {
  if (!room.interviewerEnabled) {
    room.interviewerEnabled = true;
    room.interviewerSessionId = newSessionId;
    room.interviewerEndedProblemId = null;
  }
  return { sync: structuredClone(room.toSyncPayload()), sessionId: room.interviewerSessionId };
}

export function disableInterviewerOn(room: Room): DisableResult {
  room.interviewerEnabled = false;
  room.interviewerSessionId = null;
  room.interviewerEndedProblemId = null;
  room.interviewerPendingScorecard = null;
  return {
    sync: structuredClone(room.toSyncPayload()),
    interventionsUsed: room.interviewerInterventionsUsed,
  };
}

/** The session a runner should run for this room, if any. */
export function activeSessionOf(room: Room | undefined): string | null {
  return room?.interviewerEnabled ? room.interviewerSessionId : null;
}

/**
 * Ends the named session after its scorecard; a new one waits for another problem.
 * Returns the sync to send, or null when another session runs.
 */
export function endSessionOn(
  room: Room,
  options: { sessionId: string; problemId: string | null },
): VersionedRoomState | null {
  if (room.interviewerSessionId !== options.sessionId) return null;
  room.interviewerSessionId = null;
  room.interviewerEndedProblemId = options.problemId;
  room.interviewerPendingScorecard = null;
  return structuredClone(room.toSyncPayload());
}

/** True when the interviewer is on, no session runs and the room moved to another problem. */
export function canStartNextSession(room: Room): boolean {
  return (
    room.interviewerEnabled &&
    room.interviewerSessionId === null &&
    !room.isInterviewerSessionEnded()
  );
}

/**
 * After a session ended, starts the next one once the room is on another problem. The ended
 * problem stays set, so the next session can take the ended one's transcript.
 */
export function startNextSessionOn(room: Room, newSessionId: string): string | null {
  if (!room.interviewerEnabled) return null;
  if (room.interviewerSessionId) return room.interviewerSessionId;
  if (!canStartNextSession(room)) return null;
  room.interviewerSessionId = newSessionId;
  return newSessionId;
}

/** Spends 1 intervention and starts the cooldown, or refuses at the cap or in the cooldown. */
export function reserveInterventionOn(
  room: Room,
  limits: InterventionLimits,
): InterventionReservation {
  const lastAt = room.interviewerLastInterventionAt;
  const isCoolingDown = lastAt !== null && limits.now - lastAt < limits.cooldownMs;
  const isAtCap = room.interviewerInterventionsUsed >= limits.maxInterventions;
  if (isAtCap || (isCoolingDown && !limits.bypassCooldown)) {
    return { reserved: false, used: room.interviewerInterventionsUsed, lastAt };
  }
  room.interviewerInterventionsUsed += 1;
  room.interviewerLastInterventionAt = limits.now;
  return { reserved: true, used: room.interviewerInterventionsUsed, lastAt: limits.now };
}

/** Spends 1 scorecard slot and marks it pending, or refuses at the cap. */
export function reserveScorecardOn(room: Room, request: ScorecardRequest): ScorecardReservation {
  if (room.interviewerScorecardsUsed >= request.limit) {
    return { reserved: false, used: room.interviewerScorecardsUsed };
  }
  room.interviewerScorecardsUsed += 1;
  room.interviewerPendingScorecard = {
    id: request.id,
    trigger: request.trigger,
    startedAt: request.now,
  };
  return { reserved: true, used: room.interviewerScorecardsUsed };
}

/** Ends a failed attempt's pending state; its slot stays spent. True when it was still pending. */
export function finishScorecardOn(room: Room, attemptId: string): boolean {
  if (room.interviewerPendingScorecard?.id !== attemptId) return false;
  room.interviewerPendingScorecard = null;
  return true;
}

/** Ends an attempt that never reached the model, and gives its slot back. */
export function returnScorecardOn(room: Room, attemptId: string): boolean {
  if (!finishScorecardOn(room, attemptId)) return false;
  room.interviewerScorecardsUsed = Math.max(0, room.interviewerScorecardsUsed - 1);
  return true;
}

export function disabledStatePayload(interventionsUsed: number): InterviewerStatePayload {
  return {
    enabled: false,
    phase: "awaiting_approach",
    interventionsUsed,
    interventionLimit: 0,
    transcript: [],
  };
}

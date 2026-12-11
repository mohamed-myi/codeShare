import type { Room } from "./Room.js";

// Pure room changes for the AI interviewer's spend caps, for RoomStore.update.

/** What the interviewer's client state shows from the room. */
export interface InterviewerRoomView {
  interviewerEnabled: boolean;
  interviewerInterventionsUsed: number;
}

export interface InterventionRequest {
  nowMs: number;
  maxInterventions: number;
  cooldownMs: number;
  // Direct replies skip the cooldown but still use the budget.
  bypassCooldown: boolean;
}

export interface Reservation {
  ok: boolean;
  // Count after the call, whether or not it reserved.
  used: number;
}

/** Checks the budget and the cooldown and counts 1 intervention, in one step. */
export function reserveIntervention(room: Room, request: InterventionRequest): Reservation {
  const used = room.interviewerInterventionsUsed;
  if (used >= request.maxInterventions) return { ok: false, used };
  const last = room.interviewerLastInterventionAt;
  if (!request.bypassCooldown && last !== null && request.nowMs - last < request.cooldownMs) {
    return { ok: false, used };
  }
  room.interviewerInterventionsUsed = used + 1;
  room.interviewerLastInterventionAt = request.nowMs;
  return { ok: true, used: used + 1 };
}

/** Counts 1 scorecard against the room cap, if the cap allows it. */
export function reserveScorecard(room: Room, limit: number): Reservation {
  const used = room.interviewerScorecardsUsed;
  if (used >= limit) return { ok: false, used };
  room.interviewerScorecardsUsed = used + 1;
  return { ok: true, used: used + 1 };
}

/** Turns the interviewer on or off. Returns the view to send and the room state to sync. */
export function setInterviewerEnabled(room: Room, enabled: boolean) {
  room.interviewerEnabled = enabled;
  return {
    view: interviewerViewOf(room),
    sync: structuredClone(room.toSyncPayload()),
  };
}

export function interviewerViewOf(room: Room): InterviewerRoomView {
  return {
    interviewerEnabled: room.interviewerEnabled,
    interviewerInterventionsUsed: room.interviewerInterventionsUsed,
  };
}

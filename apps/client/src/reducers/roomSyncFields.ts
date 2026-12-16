import type { RoomState } from "@codeshare/shared";

/** A field of the full room state that clients order by version. */
export type SyncField = Exclude<keyof RoomState, "stateVersion">;

// A record, so a new room state field doesn't compile until it's listed here.
const SYNC_FIELD_SET: Record<SyncField, true> = {
  roomCode: true,
  mode: true,
  maxUsers: true,
  users: true,
  problemId: true,
  language: true,
  hintsUsed: true,
  hintLimit: true,
  hintTexts: true,
  pendingHintRequest: true,
  hintRequestExpiresInMs: true,
  hintStreamActive: true,
  customTestCases: true,
  submissionsUsed: true,
  submissionLimit: true,
  executionInProgress: true,
  executionStaleInMs: true,
  executionStartedBy: true,
  isEditorResetPending: true,
  isSolutionShown: true,
  interviewerEnabled: true,
  isInterviewerSessionEnded: true,
  isScorecardPending: true,
  interviewStartedAt: true,
  interviewEndedAt: true,
  interviewTargetMinutes: true,
  interviewElapsedMs: true,
  createdAt: true,
  lastActivityAt: true,
};

export const SYNC_FIELDS = Object.keys(SYNC_FIELD_SET) as SyncField[];

/** The sync without the fields a newer event already set. */
export function withoutSkippedFields(
  sync: RoomState,
  skipped: readonly SyncField[],
): Partial<RoomState> {
  if (skipped.length === 0) return sync;
  const kept = Object.entries(sync).filter(([key]) => !skipped.includes(key as SyncField));
  return Object.fromEntries(kept) as Partial<RoomState>;
}

import type { CustomTestCase, ExecutionStartedBy, SupportedLanguage } from "@codeshare/shared";
import { ExecutionErrorType } from "@codeshare/shared";
import type { Room } from "./Room.js";

export const EDITOR_RESET_PENDING =
  "The editor still holds the previous problem's code. Reset the editor before you run or submit.";

/** Room state copied out of the mutator that took the claim. */
export interface ClaimedExecution {
  claim: string;
  problemId: string;
  language: SupportedLanguage;
  customTestCases: CustomTestCase[];
  // Epoch ms when the claim goes stale. Null when it never does.
  staleAtMs: number | null;
  // How long the claim lasts without a renewal.
  staleWindowMs: number;
  // Who took the claim. Null when the requester's seat wasn't found.
  startedBy: ExecutionStartedBy;
}

/** The request a claim is taken for. */
export interface ExecutionRequest {
  socketId: string;
  executionType: "run" | "submit";
}

export type ClaimAttempt =
  | ({ ok: true } & ClaimedExecution)
  | {
      ok: false;
      reason: string;
      errorType: ExecutionErrorType;
      // True when another run in the room is active. The refusal then changes no run state.
      isRunActive?: boolean;
    };

/** What a renewal or the finish found in the room. */
export interface ClaimCheck {
  isOwner: boolean;
  problemChanged: boolean;
  // False while the run still owns the claim.
  isOtherRunActive: boolean;
  // Set only while the run owns an active claim.
  staleAtMs: number | null;
}

/** The time left before `staleAtMs` as a payload field, measured now. Empty for null. */
export function executionStaleInField(staleAtMs: number | null): { executionStaleInMs?: number } {
  if (staleAtMs === null) return {};
  return { executionStaleInMs: Math.max(0, staleAtMs - Date.now()) };
}

export interface FinishOptions {
  claim: string;
  problemId: string;
  submissionReserved: boolean;
}

/** Mutator: checks the room limits and takes the claim, reserving 1 submission. */
export function claimExecution(room: Room, request: ExecutionRequest): ClaimAttempt {
  if (room.isEditorResetPending) {
    return {
      ok: false,
      reason: EDITOR_RESET_PENDING,
      errorType: ExecutionErrorType.EDITOR_RESET_PENDING,
    };
  }
  const check = room.canExecute();
  if (!check.allowed || room.problemId === null) {
    return {
      ok: false,
      reason: check.reason ?? "Execution not allowed.",
      errorType: ExecutionErrorType.ROOM_LIMIT,
      ...(check.isRunActive ? { isRunActive: true } : {}),
    };
  }

  const starter = room.findBySocketId(request.socketId);
  const startedBy: ExecutionStartedBy = starter
    ? { displayName: starter.displayName, executionType: request.executionType }
    : null;
  return {
    ok: true,
    claim: room.startExecution(startedBy),
    problemId: room.problemId,
    language: room.language,
    customTestCases: structuredClone(room.customTestCases),
    staleAtMs: room.executionStaleAtMs(),
    staleWindowMs: room.executionStaleMs,
    startedBy,
  };
}

/** Mutator: restarts the stale clock for the claim's owner. A lost claim changes nothing. */
export function renewClaim(
  room: Room,
  claimed: Pick<ClaimedExecution, "claim" | "problemId">,
): ClaimCheck {
  const isOwner = room.renewExecutionClaim(claimed.claim);
  return checkClaim(room, isOwner, claimed.problemId);
}

/** Mutator: clears the claim for its owner. A run that lost its claim changes nothing. */
export function finishClaim(room: Room, options: FinishOptions): ClaimCheck {
  const isOwner = room.finishExecution(options.claim, {
    refundSubmission: !options.submissionReserved,
  });
  if (isOwner) {
    room.lastActivityAt = new Date();
  }
  return checkClaim(room, isOwner, options.problemId);
}

function checkClaim(room: Room, isOwner: boolean, problemId: string): ClaimCheck {
  return {
    isOwner,
    problemChanged: room.problemId !== problemId,
    isOtherRunActive: !isOwner && room.isExecutionActive(),
    staleAtMs: isOwner ? room.executionStaleAtMs() : null,
  };
}

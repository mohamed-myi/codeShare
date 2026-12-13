import type { HintDonePayload, ProblemLoadedPayload, RoomState } from "@codeshare/shared";
import { HINT_LIMIT_BY_DIFFICULTY } from "@codeshare/shared";
import type { ClientRoomState, RoomAction } from "./roomReducer.ts";
import { type SyncField, withoutSkippedFields } from "./roomSyncFields.ts";

/** A client that joins after End gets no interviewer state, only the room sync. */
function interviewerFromSync(
  isSessionEnded: boolean,
  isScorecardPending: boolean | undefined,
): Partial<ClientRoomState> {
  if (isSessionEnded) {
    return { interviewerPhase: "wrapped", scorecardPending: false };
  }
  if (isScorecardPending) {
    return { interviewerPhase: "wrapped", scorecardPending: true };
  }
  // An older server leaves the flag out.
  return isScorecardPending === false ? { scorecardPending: false } : {};
}

// Client fields that belong to 1 problem.
const PROBLEM_SCOPED_RESET = { hintText: "", solution: null, executionResult: null } as const;

/** Applies a full state, except the fields a newer event already set. */
export function withSync(
  state: ClientRoomState,
  payload: RoomState,
  skipped: readonly SyncField[],
): ClientRoomState {
  const applies = (field: SyncField) => !skipped.includes(field);
  const {
    executionStaleInMs: _staleInMs,
    isInterviewerSessionEnded,
    isScorecardPending,
    isSolutionShown,
    stateVersion: _stateVersion,
    ...fields
  } = withoutSkippedFields(payload, skipped);
  const isNewProblem = applies("problemId") && payload.problemId !== state.problemId;
  return {
    ...state,
    ...fields,
    ...(isNewProblem ? PROBLEM_SCOPED_RESET : {}),
    ...(applies("hintStreamActive") ? { isHintStreaming: payload.hintStreamActive } : {}),
    // Absent from older servers means not shown. The text stays until the problem changes.
    ...(applies("isSolutionShown") ? { isSolutionShown: isSolutionShown === true } : {}),
    // Covers a HINT_DONE or HINT_ERROR missed while disconnected.
    ...(skipped.length === 0 ? { lastError: null } : {}),
    ...(applies("isInterviewerSessionEnded")
      ? interviewerFromSync(isInterviewerSessionEnded ?? false, isScorecardPending)
      : {}),
    // AC-M20b: the client keeps no scorecard while the AI is off.
    ...(applies("interviewerEnabled") && !payload.interviewerEnabled
      ? { scorecard: null, latestScorecard: null }
      : {}),
  };
}

/** Switches to a loaded problem, except the fields a newer event already set. */
export function withLoadedProblem(
  state: ClientRoomState,
  action: Extract<RoomAction, { type: "PROBLEM_LOADED" }>,
): ClientRoomState {
  const skipped = action.skipped ?? [];
  const loaded = action.payload;
  if (skipped.includes("problemId")) return withProblemDetail(state, loaded);
  const applies = (field: SyncField) => !skipped.includes(field);
  return {
    ...state,
    problemId: loaded.problem.id,
    currentProblem: loaded.problem,
    visibleTestCases: loaded.visibleTestCases,
    parameterNames: loaded.parameterNames ?? [],
    // Only a join's load for the shown problem carries the text; a pick never does.
    solution: loaded.solution ?? null,
    lastError: null,
    executionResult: null,
    isRunnerUnavailable: false,
    importStatus: null,
    ...(applies("hintLimit")
      ? { hintLimit: HINT_LIMIT_BY_DIFFICULTY[loaded.problem.difficulty] }
      : {}),
    ...(applies("hintsUsed") ? { hintsUsed: 0, hintText: "" } : {}),
    ...(applies("isSolutionShown") ? { isSolutionShown: loaded.solution !== undefined } : {}),
    ...(applies("pendingHintRequest") ? { pendingHintRequest: null } : {}),
    ...(applies("hintStreamActive") ? { isHintStreaming: false } : {}),
    ...(applies("customTestCases") ? { customTestCases: action.customTestCases ?? [] } : {}),
    // A switch ends any run. The join sends the current problem again after the sync.
    ...(applies("executionInProgress")
      ? { executionInProgress: loaded.problem.id === state.problemId && state.executionInProgress }
      : {}),
  };
}

/**
 * A sync has no problem detail, so an older load still fills it in for the same problem. A
 * join's load also carries the shown solution, which a sync can't (AC-M4b).
 */
function withProblemDetail(state: ClientRoomState, loaded: ProblemLoadedPayload): ClientRoomState {
  if (loaded.problem.id !== state.problemId) return state;
  const isShownText = state.isSolutionShown && loaded.solution !== undefined;
  return {
    ...state,
    currentProblem: loaded.problem,
    visibleTestCases: loaded.visibleTestCases,
    parameterNames: loaded.parameterNames ?? [],
    ...(isShownText ? { solution: loaded.solution } : {}),
  };
}

/** A sync has no hint text. Older servers don't name the problem, so their text is dropped. */
export function withOlderHintText(state: ClientRoomState, done: HintDonePayload): ClientRoomState {
  if (done.problemId === undefined || done.problemId !== state.problemId) return state;
  return { ...state, hintText: done.fullHint };
}

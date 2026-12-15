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
const PROBLEM_SCOPED_RESET: Readonly<
  Pick<
    ClientRoomState,
    | "hintTexts"
    | "streamingHintText"
    | "hasStreamChunks"
    | "announcedHint"
    | "solution"
    | "executionResult"
    | "runError"
    | "isRunnerUnavailable"
  >
> = {
  hintTexts: [],
  streamingHintText: "",
  hasStreamChunks: false,
  announcedHint: null,
  solution: null,
  executionResult: null,
  runError: null,
  isRunnerUnavailable: false,
};

/** Applies a full state, except the fields a newer event already set. */
export function withSync(
  state: ClientRoomState,
  payload: RoomState,
  skipped: readonly SyncField[],
): ClientRoomState {
  const applies = (field: SyncField) => !skipped.includes(field);
  const {
    executionStaleInMs: _staleInMs,
    hintRequestExpiresInMs,
    isInterviewerSessionEnded,
    isScorecardPending,
    isSolutionShown,
    hintTexts,
    stateVersion: _stateVersion,
    ...fields
  } = withoutSkippedFields(payload, skipped);
  const isNewProblem = applies("problemId") && payload.problemId !== state.problemId;
  return {
    ...state,
    ...fields,
    // The join snapshot restores the chat without bringing its tab forward.
    hasSyncSinceJoin: true,
    interviewerStartCount:
      state.interviewerStartCount +
      Number(
        state.hasSyncSinceJoin &&
          applies("interviewerEnabled") &&
          !state.interviewerEnabled &&
          payload.interviewerEnabled,
      ),
    ...(applies("hintRequestExpiresInMs")
      ? {
          hintDeadline:
            fields.pendingHintRequest && hintRequestExpiresInMs !== undefined
              ? Date.now() + hintRequestExpiresInMs
              : null,
          reviewHintId:
            fields.pendingHintRequest?.requestId === state.reviewHintId ? state.reviewHintId : null,
        }
      : {}),
    ...(isNewProblem ? PROBLEM_SCOPED_RESET : {}),
    // Absent from older servers (or invalid): the list the client has stays (AC-M3a).
    ...(applies("hintTexts") && hintTexts !== undefined ? { hintTexts } : {}),
    ...(applies("hintStreamActive") ? { isHintStreaming: payload.hintStreamActive } : {}),
    // A stream that ended while this client missed its last event leaves no text behind.
    ...(applies("hintStreamActive") && !payload.hintStreamActive ? { streamingHintText: "" } : {}),
    // A switch away and back during a disconnect can hide a solution without changing the id.
    ...(applies("isSolutionShown")
      ? isSolutionShown === true
        ? { isSolutionShown: true }
        : { isSolutionShown: false, solution: null }
      : {}),
    ...(applies("isInterviewerSessionEnded")
      ? {
          ...interviewerFromSync(isInterviewerSessionEnded ?? false, isScorecardPending),
          isAiSessionOpenInSync:
            payload.interviewerEnabled &&
            isInterviewerSessionEnded === false &&
            isScorecardPending !== true,
        }
      : {}),
    // AC-M20b: the client keeps no scorecard while the AI is off.
    ...(applies("interviewerEnabled") && !payload.interviewerEnabled
      ? {
          scorecard: null,
          latestScorecard: null,
          announcedChat: null,
          interviewerUnread: 0,
          interviewerTranscript: [],
        }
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
    ...(action.isPick || loaded.problem.id !== state.problemId
      ? { lastError: null, executionResult: null, runError: null, isRunnerUnavailable: false }
      : {}),
    importStatus: null,
    ...(applies("hintLimit")
      ? { hintLimit: HINT_LIMIT_BY_DIFFICULTY[loaded.problem.difficulty] }
      : {}),
    ...(applies("hintsUsed") ? { hintsUsed: 0 } : {}),
    ...(applies("hintTexts")
      ? { hintTexts: [], streamingHintText: "", hasStreamChunks: false, announcedHint: null }
      : {}),
    ...(applies("isSolutionShown") ? { isSolutionShown: loaded.solution !== undefined } : {}),
    ...(applies("pendingHintRequest")
      ? { pendingHintRequest: null, hintDeadline: null, reviewHintId: null }
      : {}),
    ...(applies("hintStreamActive") ? { isHintStreaming: false } : {}),
    ...(applies("customTestCases") ? { customTestCases: action.customTestCases ?? [] } : {}),
    // A switch ends any run. The join sends the current problem again after the sync.
    ...(applies("executionInProgress")
      ? { executionInProgress: loaded.problem.id === state.problemId && state.executionInProgress }
      : {}),
    // An ordinary switch sends no room state, so the switch itself opens the next AI session.
    ...(action.isPick && applies("isInterviewerSessionEnded")
      ? { isAiSessionOpenInSync: isNextAiSessionOpenAfterSwitch(state) }
      : {}),
  };
}

/** The server starts the next AI session on a switch unless the interview is over (AC-XF1b). */
function isNextAiSessionOpenAfterSwitch(state: ClientRoomState): boolean {
  const isInterviewOver = state.mode === "interview" && Boolean(state.interviewEndedAt);
  return state.interviewerEnabled && !isInterviewOver && !state.scorecardPending;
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

/**
 * A newer state already holds the hint in its list, so the list stays. The hint still arrived
 * now, so a stored one moves the tab and the hint is announced (AC-M9a, AC-M9c). Older servers
 * don't name the problem, so their hint is dropped.
 */
export function withOlderHintDone(state: ClientRoomState, done: HintDonePayload): ClientRoomState {
  if (done.problemId === undefined || done.problemId !== state.problemId) return state;
  const index = state.hintTexts.lastIndexOf(done.fullHint);
  return {
    ...state,
    streamingHintText: "",
    hasStreamChunks: false,
    // Room state may have emptied the buffer already, so only the chunk flag tells (AC-M9a).
    hintShownCount: state.hasStreamChunks ? state.hintShownCount : state.hintShownCount + 1,
    ...(index >= 0 ? { announcedHint: { number: index + 1, text: done.fullHint } } : {}),
  };
}

import type {
  CustomTestCase,
  ExecutionError,
  ExecutionResult,
  ExecutionStartedPayload,
  HintDonePayload,
  HintPendingPayload,
  ImportStatus,
  InterviewerHistoryPayload,
  InterviewerMessage,
  InterviewerStatePayload,
  ProblemLoadedPayload,
  PublicProblem,
  RoomClosedPayload,
  RoomState,
  Scorecard,
  SolutionRevealedPayload,
  TestCase,
  UserJoinedPayload,
} from "@codeshare/shared";
import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import { withLoadedProblem, withOlderHintDone, withSync } from "./roomStateApply.ts";
import type { SyncField } from "./roomSyncFields.ts";

/** A full state or problem load, without the fields a newer event already set. */
interface OrderedApply {
  skipped?: readonly SyncField[];
}

export type JoinFailure =
  | { kind: "full" | "unavailable" | "not_found" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

export type RoomAction =
  | { type: "JOIN_FAILED"; payload: JoinFailure }
  | { type: "JOIN_RETRY" }
  | { type: "USER_JOINED"; payload: UserJoinedPayload }
  | { type: "USER_LEFT"; payload: { userId: string } }
  | { type: "USER_REMOVED"; payload: { userId: string } }
  | ({ type: "ROOM_SYNC"; payload: RoomState } & OrderedApply)
  // The test cases added after the load. A switch shows only these.
  | ({
      type: "PROBLEM_LOADED";
      payload: ProblemLoadedPayload;
      customTestCases?: CustomTestCase[];
      /** A real pick or switch, which moves everyone to the Solver. */
      isPick?: boolean;
    } & OrderedApply)
  | { type: "PROBLEM_ERROR"; payload: { message: string } }
  | { type: "EXECUTION_STARTED"; payload: ExecutionStartedPayload }
  // Stale: a newer state already set the fields it would change.
  | { type: "EXECUTION_RESULT"; payload: ExecutionResult; isStale?: boolean }
  | { type: "EXECUTION_ERROR"; payload: ExecutionError; isStale?: boolean }
  | { type: "EXECUTION_LOCK_EXPIRED" }
  | { type: "HINT_PENDING"; payload: HintPendingPayload; announce?: boolean }
  | { type: "REVIEW_HINT"; requestId: string }
  | { type: "HINT_REVIEW_FOCUSED" }
  | { type: "HINT_CHUNK"; payload: { text: string } }
  | { type: "HINT_DONE"; payload: HintDonePayload; isStale?: boolean }
  | { type: "HINT_DENIED"; isStale?: boolean }
  | { type: "HINT_ERROR"; payload: { message: string }; isStale?: boolean }
  | { type: "IMPORT_STATUS"; payload: { status: ImportStatus; message?: string } }
  | { type: "TESTCASE_ADDED"; payload: { testCase: CustomTestCase } }
  | { type: "TESTCASE_ERROR"; payload: { message: string } }
  // Stale: a newer state already set isSolutionShown, so only the text applies.
  | { type: "SOLUTION_REVEALED"; payload: SolutionRevealedPayload; isStale?: boolean }
  | { type: "EVENT_REJECTED"; payload: { event: string; reason: string } }
  | { type: "ERROR_DISMISSED" }
  | { type: "ROOM_CLOSED"; payload: RoomClosedPayload }
  | { type: "JOIN_RETRYING" }
  | { type: "JOIN_RETRY_EXHAUSTED"; payload: { reason: string } }
  | { type: "YJS_TOKEN_ROTATED" }
  // Unversioned: a runner's state, which can't turn the interviewer on or off.
  | { type: "INTERVIEWER_STATE"; payload: InterviewerStatePayload; isUnversioned?: boolean }
  | { type: "INTERVIEWER_HISTORY"; payload: InterviewerHistoryPayload }
  | { type: "INTERVIEWER_MESSAGE"; payload: InterviewerMessage }
  | { type: "INTERVIEWER_ERROR"; payload: { message: string } }
  | { type: "INTERVIEWER_ERROR_CLEARED" }
  | { type: "INTERVIEWER_MARK_READ" }
  | { type: "INTERVIEWER_ANNOUNCED"; lastId: string }
  | { type: "SCORECARD_PENDING" }
  | { type: "SCORECARD_READY"; payload: Scorecard }
  | { type: "SCORECARD_DISMISS" }
  | { type: "SCORECARD_VIEW" };

// The stale time only arms a timer in the socket bindings; the interviewer flags set its phase.
export interface ClientRoomState
  extends Omit<
    RoomState,
    | "executionStaleInMs"
    | "hintRequestExpiresInMs"
    | "isInterviewerSessionEnded"
    | "isScorecardPending"
    | "isSolutionShown"
    | "hintTexts"
    | "stateVersion"
  > {
  /** The interviewer showed the current problem's solution. False when absent or invalid. */
  isSolutionShown: boolean;
  currentUserId: string | null;
  currentProblem: PublicProblem | null;
  visibleTestCases: TestCase[];
  parameterNames: string[];
  lastError: string | null;
  runError: string | null;
  hintConsentSeconds: number;
  hintDeadline: number | null;
  /** Only a live request creates a notice. A sync can update the card without announcing it. */
  hintRequestNotice: { requestId: string; name: string } | null;
  reviewHintId: string | null;
  /** The last run failed for a reason outside the user's code; Results shows the fixed text. */
  isRunnerUnavailable: boolean;
  /** The server destroyed the room, so nothing reconnects to it. */
  roomClosed: boolean;
  /** The seat is still held, so the join is retried. */
  isRejoining: boolean;
  joinFailure: JoinFailure | null;
  /** The join retries ran out; only a reload tries again. */
  isReloadNeeded: boolean;
  executionResult: ExecutionResult | null;
  importStatus: { status: ImportStatus; message?: string } | null;
  /** The text of each hint delivered for the current problem, in delivery order. */
  hintTexts: string[];
  /** The text of the AI hint streaming now. Client only: room state never carries it. */
  streamingHintText: string;
  /**
   * A chunk of the current stream arrived, so its `hint:done` isn't a stored hint (AC-M9a).
   * Client only: room state never clears it, unlike `streamingHintText`.
   */
  hasStreamChunks: boolean;
  /** The last hint a live `hint:done` delivered, for the announcement. Never from room state. */
  announcedHint: { number: number; text: string } | null;
  isHintStreaming: boolean;
  solution: string | null;
  interviewerTranscript: InterviewerMessage[];
  interviewerPhase: InterviewerStatePayload["phase"];
  interviewerUnread: number;
  /** Messages from the latest render, including events React batched together. */
  announcedChat: { messages: InterviewerMessage[]; pending: boolean } | null;
  hasSyncSinceJoin: boolean;
  interviewerStartCount: number;
  interviewerError: string | null;
  /** The scorecard shown in the dialog; null while the dialog is closed. */
  scorecard: Scorecard | null;
  /**
   * The last scorecard received. It stays after the dialog closes so it can be viewed again,
   * and one sent again after a server takeover isn't shown twice.
   */
  latestScorecard: Scorecard | null;
  /** An `interviewer:state` arrived since this user's own join, so the join's history phase is old. */
  hasInterviewerStateSinceJoin: boolean;
  scorecardPending: boolean;
  /**
   * The last applied room state said the AI is on, its session isn't ended and no scorecard is
   * pending. With the phase still "wrapped", the next AI session is starting (AC-XF1b).
   */
  isAiSessionOpenInSync: boolean;
  /**
   * Counts hints shown live: a stream's first chunk, or a `hint:done` with no stream before it.
   * Never room state (AC-M9a, AC-M9b, R-13).
   */
  hintShownCount: number;
  /** Counts real picks and switches, so the room shell can move to the Solver on each. */
  problemPickCount: number;
  /** The server's import setting, from this user's own join. Off until a join says it's on. */
  isImportEnabled: boolean;
}

export const initialRoomState: ClientRoomState = {
  roomCode: "",
  mode: "collaboration",
  maxUsers: 2,
  users: [],
  problemId: null,
  language: "python",
  hintsUsed: 0,
  hintLimit: 0,
  pendingHintRequest: null,
  hintStreamActive: false,
  customTestCases: [],
  submissionsUsed: 0,
  submissionLimit: 20,
  executionInProgress: false,
  executionStartedBy: null,
  isEditorResetPending: false,
  isSolutionShown: false,
  interviewerEnabled: false,
  createdAt: "",
  lastActivityAt: "",
  currentUserId: null,
  currentProblem: null,
  visibleTestCases: [],
  parameterNames: [],
  lastError: null,
  runError: null,
  hintConsentSeconds: 30,
  hintDeadline: null,
  hintRequestNotice: null,
  reviewHintId: null,
  isRunnerUnavailable: false,
  roomClosed: false,
  isRejoining: false,
  joinFailure: null,
  isReloadNeeded: false,
  executionResult: null,
  importStatus: null,
  hintTexts: [],
  streamingHintText: "",
  hasStreamChunks: false,
  announcedHint: null,
  isHintStreaming: false,
  interviewerTranscript: [],
  interviewerPhase: "awaiting_approach",
  interviewerUnread: 0,
  announcedChat: null,
  hasSyncSinceJoin: false,
  interviewerStartCount: 0,
  interviewerError: null,
  scorecard: null,
  latestScorecard: null,
  hasInterviewerStateSinceJoin: false,
  scorecardPending: false,
  isAiSessionOpenInSync: false,
  hintShownCount: 0,
  problemPickCount: 0,
  solution: null,
  isImportEnabled: false,
};

const INTERVIEWER_REQUESTS = new Set<string>([
  SocketEvents.INTERVIEWER_TOGGLE,
  SocketEvents.INTERVIEWER_USER_MESSAGE,
  SocketEvents.INTERVIEWER_END,
]);

export function roomReducer(state: ClientRoomState, action: RoomAction): ClientRoomState {
  switch (action.type) {
    case "ROOM_SYNC":
      return withSync(state, action.payload, action.skipped ?? []);

    case "USER_JOINED": {
      const newUser = {
        id: action.payload.userId,
        displayName: action.payload.displayName,
        role: action.payload.role,
        connected: true,
      };
      const isOwnJoin = Boolean(action.payload.reconnectToken);
      const currentUserId = isOwnJoin ? action.payload.userId : state.currentUserId;
      const joined = isOwnJoin
        ? {
            ...state,
            currentUserId,
            joinFailure: null,
            isRejoining: false,
            isReloadNeeded: false,
            isImportEnabled: action.payload.isImportEnabled === true,
            lastError: null,
            hintConsentSeconds: action.payload.hintConsentSeconds ?? 30,
            hintRequestNotice: null,
            reviewHintId: null,
            // The join's history brings back what belongs to the room's current AI session; a
            // chat or scorecard from before a Turn off must not stay on the page (AC-M5g).
            interviewerTranscript: [],
            announcedChat: null,
            hasSyncSinceJoin: false,
            latestScorecard: null,
            scorecard: null,
            hasInterviewerStateSinceJoin: false,
          }
        : { ...state, currentUserId };
      const existingIndex = state.users.findIndex((u) => u.id === action.payload.userId);
      if (existingIndex >= 0) {
        const updated = [...state.users];
        updated[existingIndex] = newUser;
        return { ...joined, users: updated };
      }
      return { ...joined, users: [...state.users, newUser] };
    }

    case "USER_LEFT":
      return {
        ...state,
        users: state.users.map((u) =>
          u.id === action.payload.userId ? { ...u, connected: false } : u,
        ),
      };

    case "USER_REMOVED":
      return { ...state, users: state.users.filter((u) => u.id !== action.payload.userId) };

    case "PROBLEM_LOADED": {
      const loaded = withLoadedProblem(state, action);
      const withRun = loaded.executionInProgress ? loaded : { ...loaded, executionStartedBy: null };
      return action.isPick ? { ...withRun, problemPickCount: state.problemPickCount + 1 } : withRun;
    }

    case "PROBLEM_ERROR":
      return { ...state, lastError: action.payload.message };

    case "IMPORT_STATUS":
      return { ...state, importStatus: action.payload };

    case "REVIEW_HINT":
      return state.pendingHintRequest?.requestId === action.requestId
        ? { ...state, reviewHintId: action.requestId }
        : state;
    case "HINT_REVIEW_FOCUSED":
      return { ...state, reviewHintId: null };
    case "HINT_PENDING":
      return {
        ...state,
        hintDeadline: Date.now() + action.payload.expiresInMs,
        ...(action.announce
          ? {
              hintRequestNotice: {
                requestId: action.payload.requestId,
                name: action.payload.displayName,
              },
            }
          : {}),
        pendingHintRequest: {
          requestedBy: action.payload.requestedBy,
          requestedAt: new Date().toISOString(),
          requestId: action.payload.requestId,
        },
      };

    // The error ends the stream its chunks came from, so their text goes (AC-XD3a).
    case "HINT_ERROR":
      if (action.isStale) {
        return { ...state, lastError: action.payload.message, streamingHintText: "" };
      }
      return {
        ...state,
        lastError: action.payload.message,
        streamingHintText: "",
        hasStreamChunks: false,
        isHintStreaming: false,
        pendingHintRequest: null,
        hintDeadline: null,
        reviewHintId: null,
      };

    case "EXECUTION_STARTED":
      return {
        ...state,
        executionInProgress: true,
        executionStartedBy: action.payload.startedBy
          ? { displayName: action.payload.startedBy, executionType: action.payload.executionType }
          : null,
        executionResult: null,
        lastError: null,
        runError: null,
        isRunnerUnavailable: false,
      };

    case "EXECUTION_RESULT":
      if (action.isStale) {
        // A stale result keeps the newer run's error, so the runner error stays too.
        return { ...state, executionResult: action.payload };
      }
      return {
        ...state,
        executionInProgress: false,
        executionStartedBy: null,
        executionResult: action.payload,
        lastError: null,
        runError: null,
        isRunnerUnavailable: false,
      };

    case "EXECUTION_ERROR": {
      const isRunner = action.payload.errorType === ExecutionErrorType.RUNNER_UNAVAILABLE;
      // A runner error shows only in Results, with fixed text, never the payload's message.
      const shown = isRunner
        ? { lastError: null, runError: null, isRunnerUnavailable: true }
        : {
            lastError: action.payload.message,
            runError: action.payload.message,
            isRunnerUnavailable: false,
          };
      if (action.isStale) return { ...state, ...shown };
      // The newer run's own result unlocks.
      const isRunActive = action.payload.isRunStillActive === true && state.executionInProgress;
      return {
        ...state,
        executionInProgress: isRunActive,
        executionStartedBy: isRunActive ? state.executionStartedBy : null,
        ...shown,
      };
    }

    case "EXECUTION_LOCK_EXPIRED":
      return { ...state, executionInProgress: false, executionStartedBy: null };

    case "HINT_CHUNK":
      return {
        ...state,
        streamingHintText: state.streamingHintText + action.payload.text,
        hasStreamChunks: true,
        isHintStreaming: true,
        // Only the first chunk of a stream counts; a stream known from room state doesn't.
        hintShownCount: state.isHintStreaming ? state.hintShownCount : state.hintShownCount + 1,
      };

    case "HINT_DONE": {
      if (action.isStale) return withOlderHintDone(state, action.payload);
      const hintTexts = [...state.hintTexts, action.payload.fullHint];
      return {
        ...state,
        hintTexts,
        streamingHintText: "",
        hasStreamChunks: false,
        announcedHint: { number: hintTexts.length, text: action.payload.fullHint },
        // A stored hint has no chunk before it; a stream already counted its first chunk.
        hintShownCount: state.hasStreamChunks ? state.hintShownCount : state.hintShownCount + 1,
        hintsUsed: state.hintsUsed + 1,
        isHintStreaming: false,
        pendingHintRequest: null,
        hintDeadline: null,
        reviewHintId: null,
      };
    }

    case "HINT_DENIED":
      if (action.isStale) return state;
      return {
        ...state,
        pendingHintRequest: null,
        hintDeadline: null,
        reviewHintId: null,
        isHintStreaming: false,
      };

    case "TESTCASE_ADDED":
      return {
        ...state,
        lastError: null,
        customTestCases: [...state.customTestCases, action.payload.testCase],
      };

    case "TESTCASE_ERROR":
      return { ...state, lastError: action.payload.message };

    case "SOLUTION_REVEALED": {
      // A reveal can arrive after a switch. Older servers send no problemId.
      const { problemId } = action.payload;
      if (problemId !== undefined && problemId !== state.problemId) return state;
      if (action.isStale && !state.isSolutionShown) return state;
      return {
        ...state,
        solution: action.payload.solution,
        ...(action.isStale ? {} : { isSolutionShown: true }),
      };
    }

    case "EVENT_REJECTED": {
      const { event, reason } = action.payload;
      const isJoin = event === SocketEvents.USER_JOIN;
      // Like an interviewer error: the panel shows it, and End works again.
      const interviewer = INTERVIEWER_REQUESTS.has(event)
        ? { interviewerError: reason, scorecardPending: false }
        : {};
      return {
        ...state,
        lastError: reason,
        ...(event === SocketEvents.CODE_RUN || event === SocketEvents.CODE_SUBMIT
          ? { runError: reason, isRunnerUnavailable: false }
          : {}),
        isRejoining: isJoin ? false : state.isRejoining,
        ...interviewer,
      };
    }

    case "ERROR_DISMISSED":
      return state.lastError === null ? state : { ...state, lastError: null };

    case "ROOM_CLOSED":
      return { ...state, roomClosed: true, isRejoining: false, lastError: action.payload.reason };

    case "JOIN_FAILED":
      return { ...state, joinFailure: action.payload, isRejoining: false, isReloadNeeded: false };
    case "JOIN_RETRY":
      return { ...state, joinFailure: null, isRejoining: true, lastError: null };
    case "JOIN_RETRYING":
      return { ...state, isRejoining: true, lastError: null };

    case "JOIN_RETRY_EXHAUSTED":
      return {
        ...state,
        isRejoining: false,
        isReloadNeeded: true,
        lastError: action.payload.reason,
      };

    // Forces a re-render so YjsProvider picks up the rotated yjsToken from sessionStorage.
    // Returning a new object reference (even with identical data) triggers React's state update.
    case "YJS_TOKEN_ROTATED":
      return { ...state };

    case "INTERVIEWER_STATE": {
      // Each turn on or off comes with a versioned room sync.
      const enabled = action.isUnversioned ? state.interviewerEnabled : action.payload.enabled;
      return {
        ...state,
        interviewerEnabled: enabled,
        interviewerStartCount:
          state.interviewerStartCount + Number(enabled && !state.interviewerEnabled),
        interviewerPhase: action.payload.phase,
        interviewerTranscript: action.payload.transcript,
        interviewerError: null,
        hasInterviewerStateSinceJoin: true,
        // Only a wrapped session has a scorecard on the way.
        scorecardPending: action.payload.phase === "wrapped" && state.scorecardPending,
        // AC-M20b: the client keeps no scorecard while the AI is off.
        ...(enabled
          ? {}
          : { interviewerUnread: 0, announcedChat: null, scorecard: null, latestScorecard: null }),
      };
    }

    case "INTERVIEWER_HISTORY": {
      if (!state.interviewerEnabled) return state;
      const { transcript, phase, lastScorecard } = action.payload;
      const replayed = new Set(transcript.map((message) => message.id));
      // A live message that came after this user's join and isn't in the replay stays.
      const live = state.interviewerTranscript.filter((message) => !replayed.has(message.id));
      return {
        ...state,
        interviewerTranscript: [...transcript, ...live],
        ...(state.hasInterviewerStateSinceJoin ? {} : { interviewerPhase: phase }),
        // Offered again through "View scorecard"; the dialog doesn't open by itself (AC-M5f).
        latestScorecard: state.latestScorecard ?? lastScorecard,
      };
    }

    case "INTERVIEWER_MESSAGE": {
      if (state.interviewerTranscript.some((message) => message.id === action.payload.id)) {
        return state;
      }
      const viewer = state.users.find((user) => user.id === state.currentUserId);
      // Only candidates send messages in interviews. Peers can share a display name.
      const announce =
        action.payload.role === "interviewer" ||
        (state.mode === "interview"
          ? viewer?.role === "interviewer"
          : viewer && viewer.displayName !== action.payload.authorName);
      return {
        ...state,
        announcedChat: announce
          ? {
              messages: state.announcedChat?.pending
                ? [...state.announcedChat.messages, action.payload]
                : [action.payload],
              pending: true,
            }
          : state.announcedChat,
        interviewerTranscript: [...state.interviewerTranscript, action.payload],
        interviewerUnread:
          action.payload.role === "interviewer"
            ? state.interviewerUnread + 1
            : state.interviewerUnread,
      };
    }

    // An error during a scorecard means it isn't coming, so End works again.
    case "INTERVIEWER_ERROR":
      return { ...state, interviewerError: action.payload.message, scorecardPending: false };

    case "INTERVIEWER_ERROR_CLEARED":
      return state.interviewerError === null ? state : { ...state, interviewerError: null };

    case "INTERVIEWER_ANNOUNCED": {
      const batch = state.announcedChat;
      if (!batch?.pending || batch.messages.at(-1)?.id !== action.lastId) return state;
      return { ...state, announcedChat: { messages: batch.messages, pending: false } };
    }

    case "INTERVIEWER_MARK_READ":
      return state.interviewerUnread === 0 ? state : { ...state, interviewerUnread: 0 };

    case "SCORECARD_PENDING":
      return { ...state, scorecardPending: true };

    case "SCORECARD_READY":
      if (action.payload.generatedAt === state.latestScorecard?.generatedAt) {
        return state.scorecardPending ? { ...state, scorecardPending: false } : state;
      }
      return {
        ...state,
        scorecard: action.payload,
        latestScorecard: action.payload,
        scorecardPending: false,
      };

    case "SCORECARD_DISMISS":
      return { ...state, scorecard: null };

    case "SCORECARD_VIEW":
      return state.latestScorecard ? { ...state, scorecard: state.latestScorecard } : state;

    default:
      return state;
  }
}

/**
 * The chat messages for the current problem. The full transcript stays in state, so switching
 * back shows that problem's messages again. `hiddenCount` counts the other problems' messages.
 */
export function selectVisibleTranscript(
  transcript: InterviewerMessage[],
  problemId: string | null,
): { messages: InterviewerMessage[]; hiddenCount: number } {
  if (problemId === null) return { messages: transcript, hiddenCount: 0 };
  const messages = transcript.filter((message) => message.problemId === problemId);
  return { messages, hiddenCount: transcript.length - messages.length };
}

import type {
  CustomTestCase,
  ExecutionError,
  ExecutionResult,
  ExecutionStartedPayload,
  HintDonePayload,
  HintPendingPayload,
  ImportStatus,
  InterviewerMessage,
  InterviewerStatePayload,
  Problem,
  ProblemLoadedPayload,
  RoomClosedPayload,
  RoomState,
  Scorecard,
  SolutionRevealedPayload,
  TestCase,
  UserJoinedPayload,
} from "@codeshare/shared";
import { HINT_LIMIT_BY_DIFFICULTY, SocketEvents } from "@codeshare/shared";

export type RoomAction =
  | { type: "USER_JOINED"; payload: UserJoinedPayload }
  | { type: "USER_LEFT"; payload: { userId: string } }
  | { type: "ROOM_SYNC"; payload: RoomState }
  // Stale: a newer state already set the fields it would change.
  | { type: "PROBLEM_LOADED"; payload: ProblemLoadedPayload; isStale?: boolean }
  | { type: "PROBLEM_ERROR"; payload: { message: string } }
  | { type: "EXECUTION_STARTED"; payload: ExecutionStartedPayload }
  | { type: "EXECUTION_RESULT"; payload: ExecutionResult }
  | { type: "EXECUTION_ERROR"; payload: ExecutionError }
  | { type: "EXECUTION_LOCK_EXPIRED" }
  | { type: "HINT_PENDING"; payload: HintPendingPayload }
  | { type: "HINT_CHUNK"; payload: { text: string } }
  | { type: "HINT_DONE"; payload: HintDonePayload; isStale?: boolean }
  | { type: "HINT_DENIED" }
  | { type: "HINT_ERROR"; payload: { message: string }; isStale?: boolean }
  | { type: "IMPORT_STATUS"; payload: { status: ImportStatus; message?: string } }
  | { type: "TESTCASE_ADDED"; payload: { testCase: CustomTestCase } }
  | { type: "TESTCASE_ERROR"; payload: { message: string } }
  | { type: "SOLUTION_REVEALED"; payload: SolutionRevealedPayload }
  | { type: "EVENT_REJECTED"; payload: { event: string; reason: string } }
  | { type: "ROOM_CLOSED"; payload: RoomClosedPayload }
  | { type: "JOIN_RETRYING" }
  | { type: "JOIN_RETRY_EXHAUSTED"; payload: { reason: string } }
  | { type: "YJS_TOKEN_ROTATED" }
  | { type: "INTERVIEWER_STATE"; payload: InterviewerStatePayload }
  | { type: "INTERVIEWER_MESSAGE"; payload: InterviewerMessage }
  | { type: "INTERVIEWER_ERROR"; payload: { message: string } }
  | { type: "INTERVIEWER_MARK_READ" }
  | { type: "SCORECARD_PENDING" }
  | { type: "SCORECARD_READY"; payload: Scorecard }
  | { type: "SCORECARD_DISMISS" };

// The stale time only arms a timer in the socket bindings; the interviewer flags set its phase.
export interface ClientRoomState
  extends Omit<
    RoomState,
    "executionStaleInMs" | "isInterviewerSessionEnded" | "isScorecardPending" | "stateVersion"
  > {
  currentUserId: string | null;
  currentProblem: Problem | null;
  visibleTestCases: TestCase[];
  parameterNames: string[];
  lastError: string | null;
  /** The server destroyed the room, so nothing reconnects to it. */
  roomClosed: boolean;
  /** The seat is still held, so the join is retried. */
  isRejoining: boolean;
  /** The join retries ran out; only a reload tries again. */
  isReloadNeeded: boolean;
  executionResult: ExecutionResult | null;
  importStatus: { status: ImportStatus; message?: string } | null;
  hintText: string;
  isHintStreaming: boolean;
  solution: string | null;
  interviewerTranscript: InterviewerMessage[];
  interviewerPhase: InterviewerStatePayload["phase"];
  interviewerUnread: number;
  interviewerError: string | null;
  scorecard: Scorecard | null;
  /** The last scorecard received, so one sent again after a server takeover isn't shown twice. */
  lastScorecardAt: string | null;
  scorecardPending: boolean;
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
  isEditorResetPending: false,
  interviewerEnabled: false,
  createdAt: "",
  lastActivityAt: "",
  currentUserId: null,
  currentProblem: null,
  visibleTestCases: [],
  parameterNames: [],
  lastError: null,
  roomClosed: false,
  isRejoining: false,
  isReloadNeeded: false,
  executionResult: null,
  importStatus: null,
  hintText: "",
  isHintStreaming: false,
  interviewerTranscript: [],
  interviewerPhase: "awaiting_approach",
  interviewerUnread: 0,
  interviewerError: null,
  scorecard: null,
  lastScorecardAt: null,
  scorecardPending: false,
  solution: null,
};

const INTERVIEWER_REQUESTS = new Set<string>([
  SocketEvents.INTERVIEWER_TOGGLE,
  SocketEvents.INTERVIEWER_USER_MESSAGE,
  SocketEvents.INTERVIEWER_END,
]);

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

/** A sync has no problem detail, so an older load still fills it in for the same problem. */
function withProblemDetail(state: ClientRoomState, loaded: ProblemLoadedPayload): ClientRoomState {
  if (loaded.problem.id !== state.problemId) return state;
  return {
    ...state,
    currentProblem: loaded.problem,
    visibleTestCases: loaded.visibleTestCases,
    parameterNames: loaded.parameterNames ?? [],
  };
}

/** A sync has no hint text. Older servers don't name the problem, so their text is dropped. */
function withOlderHintText(state: ClientRoomState, done: HintDonePayload): ClientRoomState {
  if (done.problemId === undefined || done.problemId !== state.problemId) return state;
  return { ...state, hintText: done.fullHint };
}

export function roomReducer(state: ClientRoomState, action: RoomAction): ClientRoomState {
  switch (action.type) {
    case "ROOM_SYNC": {
      const {
        executionStaleInMs: _staleInMs,
        isInterviewerSessionEnded,
        isScorecardPending,
        stateVersion: _stateVersion,
        ...sync
      } = action.payload;
      // Covers a HINT_DONE or HINT_ERROR missed while disconnected.
      return {
        ...state,
        ...sync,
        isHintStreaming: sync.hintStreamActive,
        lastError: null,
        ...interviewerFromSync(isInterviewerSessionEnded ?? false, isScorecardPending),
      };
    }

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
        ? { ...state, currentUserId, isRejoining: false, isReloadNeeded: false }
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

    case "PROBLEM_LOADED":
      if (action.isStale) return withProblemDetail(state, action.payload);
      return {
        ...state,
        // A switch ends any run. The join sends the current problem again after the sync.
        executionInProgress:
          action.payload.problem.id === state.problemId && state.executionInProgress,
        problemId: action.payload.problem.id,
        currentProblem: action.payload.problem,
        visibleTestCases: action.payload.visibleTestCases,
        parameterNames: action.payload.parameterNames ?? [],
        hintLimit: HINT_LIMIT_BY_DIFFICULTY[action.payload.problem.difficulty],
        hintsUsed: 0,
        customTestCases: [],
        pendingHintRequest: null,
        hintText: "",
        isHintStreaming: false,
        solution: null,
        lastError: null,
        executionResult: null,
        importStatus: null,
      };

    case "PROBLEM_ERROR":
      return { ...state, lastError: action.payload.message };

    case "IMPORT_STATUS":
      return { ...state, importStatus: action.payload };

    case "HINT_PENDING":
      return {
        ...state,
        pendingHintRequest: {
          requestedBy: action.payload.requestedBy,
          requestedAt: new Date().toISOString(),
          requestId: action.payload.requestId,
        },
      };

    case "HINT_ERROR":
      if (action.isStale) return { ...state, lastError: action.payload.message };
      return {
        ...state,
        lastError: action.payload.message,
        isHintStreaming: false,
        pendingHintRequest: null,
      };

    case "EXECUTION_STARTED":
      return {
        ...state,
        executionInProgress: true,
        executionResult: null,
        lastError: null,
      };

    case "EXECUTION_RESULT":
      return {
        ...state,
        executionInProgress: false,
        executionResult: action.payload,
        lastError: null,
      };

    case "EXECUTION_ERROR":
      return {
        ...state,
        // The newer run's own result unlocks.
        executionInProgress: action.payload.isRunStillActive === true && state.executionInProgress,
        lastError: action.payload.message,
      };

    case "EXECUTION_LOCK_EXPIRED":
      return { ...state, executionInProgress: false };

    case "HINT_CHUNK":
      return { ...state, hintText: state.hintText + action.payload.text, isHintStreaming: true };

    case "HINT_DONE":
      if (action.isStale) return withOlderHintText(state, action.payload);
      return {
        ...state,
        hintText: action.payload.fullHint,
        hintsUsed: state.hintsUsed + 1,
        isHintStreaming: false,
        pendingHintRequest: null,
      };

    case "HINT_DENIED":
      return {
        ...state,
        pendingHintRequest: null,
        isHintStreaming: false,
        lastError: "Hint request denied.",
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
      return { ...state, solution: action.payload.solution };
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
        isRejoining: isJoin ? false : state.isRejoining,
        ...interviewer,
      };
    }

    case "ROOM_CLOSED":
      return { ...state, roomClosed: true, isRejoining: false, lastError: action.payload.reason };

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

    case "INTERVIEWER_STATE":
      return {
        ...state,
        interviewerEnabled: action.payload.enabled,
        interviewerPhase: action.payload.phase,
        interviewerTranscript: action.payload.transcript,
        interviewerError: null,
        // Only a wrapped session has a scorecard on the way.
        scorecardPending: action.payload.phase === "wrapped" && state.scorecardPending,
        ...(action.payload.enabled ? {} : { interviewerUnread: 0 }),
      };

    case "INTERVIEWER_MESSAGE": {
      if (state.interviewerTranscript.some((message) => message.id === action.payload.id)) {
        return state;
      }
      return {
        ...state,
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

    case "INTERVIEWER_MARK_READ":
      return state.interviewerUnread === 0 ? state : { ...state, interviewerUnread: 0 };

    case "SCORECARD_PENDING":
      return { ...state, scorecardPending: true };

    case "SCORECARD_READY":
      if (action.payload.generatedAt === state.lastScorecardAt) {
        return state.scorecardPending ? { ...state, scorecardPending: false } : state;
      }
      return {
        ...state,
        scorecard: action.payload,
        lastScorecardAt: action.payload.generatedAt,
        scorecardPending: false,
      };

    case "SCORECARD_DISMISS":
      return { ...state, scorecard: null };

    default:
      return state;
  }
}

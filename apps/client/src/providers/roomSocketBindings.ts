import type {
  ClientLogEvent,
  EventRejectedPayload,
  ExecutionError,
  ExecutionResultPayload,
  HintDonePayload,
  HintErrorPayload,
  HintPendingPayload,
  ImportStatusPayload,
  InterviewerMessage,
  ProblemLoadedPayload,
  RoomState,
  Scorecard,
  TestCaseAddedPayload,
  UserJoinedPayload,
  UserLeftPayload,
  YjsTokenRotatedPayload,
} from "@codeshare/shared";
import {
  CLIENT_LOG_EVENTS,
  displayNameSchema,
  eventRejectedPayloadSchema,
  executionRenewedPayloadSchema,
  executionStartedBySchema,
  executionStartedPayloadSchema,
  hasSolutionSchema,
  hintDeniedPayloadSchema,
  hintPendingPayloadSchema,
  hintRequestExpiresInMsSchema,
  hintTextsSchema,
  interviewEndedPayloadSchema,
  interviewerHistoryPayloadSchema,
  interviewerMessageSchema,
  interviewerStatePayloadSchema,
  interviewTargetChangedPayloadSchema,
  isSolutionShownSchema,
  JOIN_REJECTION_CODES,
  joinSolutionSchema,
  problemLoadedPickSchema,
  roomClosedPayloadSchema,
  SocketEvents,
  scorecardSchema,
  solutionRevealedPayloadSchema,
  userDepartedPayloadSchema,
  userJoinedPayloadSchema,
} from "@codeshare/shared";
import type { Dispatch } from "react";
import type { Socket } from "socket.io-client";
import type { BrowserLogInput } from "../lib/logger.ts";
import { roomTokenKey } from "../lib/roomTokens.ts";
import { getJoinAckDelayMs } from "../lib/testControls.ts";
import type { JoinFailure, RoomAction } from "../reducers/roomReducer.ts";
import { SYNC_FIELDS, type SyncField } from "../reducers/roomSyncFields.ts";
import { createExecutionLockTimer } from "./executionLockTimer.ts";
import { createJoinRetry } from "./joinRetry.ts";
import type { Notify } from "./NoticeProvider.tsx";
import { parseServerPayload } from "./parseServerPayload.ts";
import { createRoomStateOrder, stateVersionOf } from "./roomStateOrder.ts";

const JOIN_MARKER = "__codeshareJoinedSocketId";
// The socket id on which this user's own `user:joined` last arrived.
const SEATED_MARKER = "__codeshareSeatedSocketId";

// The sync fields each kind of event sets.
const HINT_REQUEST_FIELDS: readonly SyncField[] = [
  "pendingHintRequest",
  "hintRequestExpiresInMs",
  "hintStreamActive",
];
const HINT_DONE_FIELDS: readonly SyncField[] = [...HINT_REQUEST_FIELDS, "hintsUsed", "hintTexts"];
const RUN_FIELDS: readonly SyncField[] = [
  "executionInProgress",
  "executionStaleInMs",
  "executionStartedBy",
];
const INTERVIEWER_FIELDS: readonly SyncField[] = [
  "interviewerEnabled",
  "isInterviewerSessionEnded",
  "isScorecardPending",
];

/** What a sent join carried. Only a join with a token can find its seat held. */
type JoinSent = "with_token" | "without_token";

type MarkedSocket = Socket & {
  [JOIN_MARKER]?: string;
  [SEATED_MARKER]?: string;
};

interface RoomLogger {
  debug: (entry: BrowserLogInput) => Promise<void> | void;
  warn: (entry: BrowserLogInput) => Promise<void> | void;
  error: (entry: BrowserLogInput) => Promise<void> | void;
}

interface SessionPersistFailureLoggerOptions {
  logger: RoomLogger;
  roomCode: string | undefined;
  socket: Socket;
}

interface EmitJoinOptions extends SessionPersistFailureLoggerOptions {
  logSessionPersistFailure: (
    error: unknown,
    storageKey: string,
    event?: ClientLogEvent,
  ) => Promise<void>;
}

interface RoomSocketHandlerOptions extends SessionPersistFailureLoggerOptions {
  dispatch: Dispatch<RoomAction>;
  /**
   * Shows an overlay notice. Only call it from an event that says something happened now;
   * room state sent on a join, a reload or a reconnect never notifies.
   */
  notify?: Notify;
  logSessionPersistFailure: (
    error: unknown,
    storageKey: string,
    event?: ClientLogEvent,
  ) => Promise<void>;
}

interface RoomSocketHandlers {
  onConnect: () => void;
  onRoomFull: () => void;
  onDisconnect: () => void;
  onUserJoined: (payload: UserJoinedPayload) => void;
  onUserLeft: (payload: UserLeftPayload) => void;
  onUserDeparted: (payload: unknown) => void;
  onRoomSync: (payload: RoomState) => void;
  onExecutionStarted: (payload: unknown) => void;
  onExecutionRenewed: (payload: unknown) => void;
  onExecutionResult: (payload: ExecutionResultPayload) => void;
  onExecutionError: (payload: ExecutionError) => void;
  onHintPending: (payload: HintPendingPayload) => void;
  onHintChunk: (payload: { text: string }) => void;
  onHintDone: (payload: HintDonePayload) => void;
  // Older servers send no payload.
  onHintDenied: (payload?: unknown) => void;
  onEventRejected: (payload: EventRejectedPayload) => void;
  onProblemLoaded: (payload: ProblemLoadedPayload) => void;
  onProblemError: (payload: { message: string }) => void;
  onImportStatus: (payload: ImportStatusPayload) => void;
  onHintError: (payload: HintErrorPayload) => void;
  onTestcaseAdded: (payload: TestCaseAddedPayload) => void;
  onTestcaseError: (payload: { message: string }) => void;
  onSolutionRevealed: (payload: unknown) => void;
  onRoomClosed: (payload: unknown) => void;
  onYjsTokenRotated: (payload: YjsTokenRotatedPayload) => void;
  onInterviewerState: (payload: unknown) => void;
  onInterviewerHistory: (payload: unknown) => void;
  onInterviewerMessage: (payload: InterviewerMessage) => void;
  onInterviewerError: (payload: { message: string }) => void;
  onInterviewEnded: (payload: unknown) => void;
  onInterviewTargetChanged: (payload: unknown) => void;
  onScorecardPending: () => void;
  onScorecardReady: (payload: Scorecard) => void;
  cleanup?: () => void;
}

export function createSessionPersistFailureLogger({
  logger,
  roomCode,
  socket,
}: SessionPersistFailureLoggerOptions) {
  return async (
    error: unknown,
    storageKey: string,
    event: ClientLogEvent = CLIENT_LOG_EVENTS.CLIENT_SESSION_PERSIST_FAILED,
  ) => {
    await logger.error({
      event,
      roomCode,
      socketId: socket.id,
      error: error instanceof Error ? error : new Error("Session persistence failed."),
      context: {
        storage_key: storageKey,
      },
    });
  };
}

/** Sends the join once per connection. Returns what it sent, or null when it sent nothing. */
export function emitJoin({
  socket,
  roomCode,
  logger,
  logSessionPersistFailure,
}: EmitJoinOptions): JoinSent | null {
  const markedSocket = socket as MarkedSocket;
  let displayName: string | null = null;

  try {
    displayName = sessionStorage.getItem("displayName")?.trim() ?? null;
  } catch (error) {
    void logSessionPersistFailure(
      error,
      "displayName",
      CLIENT_LOG_EVENTS.CLIENT_STORAGE_READ_FAILED,
    );
    return null;
  }

  if (!displayName || !socket.connected || !socket.id || markedSocket[JOIN_MARKER] === socket.id) {
    return null;
  }

  markedSocket[JOIN_MARKER] = socket.id;

  try {
    const reconnectToken = sessionStorage.getItem(roomTokenKey("reconnectToken", roomCode));
    socket.emit(
      SocketEvents.USER_JOIN,
      reconnectToken ? { displayName, reconnectToken } : { displayName },
    );
    return reconnectToken ? "with_token" : "without_token";
  } catch (error) {
    delete markedSocket[JOIN_MARKER];
    void logger.error({
      event: CLIENT_LOG_EVENTS.CLIENT_JOIN_EMIT_FAILED,
      roomCode,
      socketId: socket.id,
      error: error instanceof Error ? error : new Error("Join emission failed."),
    });
    return null;
  }
}

export function clearJoinMarker(socket: Socket) {
  delete (socket as MarkedSocket)[JOIN_MARKER];
}

/** True when this user's own `user:joined` arrived since the socket last connected. */
export function isOwnJoinComplete(socket: Socket): boolean {
  const seatedOn = (socket as MarkedSocket)[SEATED_MARKER];
  return seatedOn !== undefined && seatedOn === socket.id;
}

function storeSessionValue(
  payloadValue: string | undefined,
  storageKey: string,
  logSessionPersistFailure: (
    error: unknown,
    storageKey: string,
    event?: ClientLogEvent,
  ) => Promise<void>,
) {
  if (!payloadValue) {
    return;
  }

  try {
    sessionStorage.setItem(storageKey, payloadValue);
  } catch (error) {
    void logSessionPersistFailure(error, storageKey);
  }
}

/** The notice for a real pick or switch, or null for a load that isn't one. */
/**
 * Keeps only the public problem: `hasSolution` checked with Zod (invalid counts as false), and
 * no solution text even if an older server sent one (R-1, R-21).
 */
function withPublicProblem(payload: ProblemLoadedPayload): ProblemLoadedPayload {
  const { solution: _dropped, ...problem } = payload.problem as ProblemLoadedPayload["problem"] & {
    solution?: unknown;
  };
  // A join's shown solution sits at the top level; an invalid one is dropped (R-1).
  const { solution: joinSolution, ...rest } = payload;
  const solution = joinSolutionSchema.safeParse(joinSolution).data;
  return {
    ...rest,
    problem: { ...problem, hasSolution: hasSolutionSchema.parse(problem.hasSolution) },
    ...(solution === undefined ? {} : { solution }),
  };
}

function pickNoticeText(payload: ProblemLoadedPayload): string | null {
  const pick = problemLoadedPickSchema.safeParse(payload).data;
  if (!pick?.pickedBy) return null;
  const title = payload.problem.title;
  if (!pick.isSwitch) return `${pick.pickedBy} picked ${title}`;
  const reset = pick.isEditorReset ? " The editor was reset." : "";
  return `${pick.pickedBy} switched to ${title}.${reset}`;
}

export function createRoomSocketHandlers({
  dispatch,
  notify = () => {},
  logger,
  roomCode,
  socket,
  logSessionPersistFailure,
}: RoomSocketHandlerOptions): RoomSocketHandlers {
  const pendingTimers = new Set<number>();
  const joinAckDelayMs = getJoinAckDelayMs();
  const lockTimer = createExecutionLockTimer(() => dispatch({ type: "EXECUTION_LOCK_EXPIRED" }));
  const checkFor = (socketEvent: string) => ({ logger, roomCode, socket, socketEvent });
  let lastJoin: JoinSent | null = null;
  // A hint request is announced once, and never to the user who made it (R-13).
  let ownUserId: string | null = null;
  let hintConsentSeconds = 30;
  // From this user's own join, so the reveal notice goes to the candidate only (AC-XD6).
  let ownRole: string | null = null;
  let lastAnnouncedHintRequestId: string | null = null;
  // Checked before dispatch, so a dropped sync can't change the run lock timer.
  const order = createRoomStateOrder();
  // The version of the last event that listed each user, so an older departure can't remove a
  // user who came back (AC-M13b).
  const addedAt = new Map<string, number>();
  const recordAdded = (userId: string, payload: unknown) => {
    const version = stateVersionOf(payload);
    if (version === undefined) return;
    addedAt.set(userId, Math.max(addedAt.get(userId) ?? version, version));
  };
  const sendJoin = () => {
    lastJoin = emitJoin({ socket, roomCode, logger, logSessionPersistFailure }) ?? lastJoin;
  };
  const joinRetry = createJoinRetry(() => {
    clearJoinMarker(socket);
    sendJoin();
  });
  const failJoin = (payload: JoinFailure) => {
    joinRetry.stop();
    socket.io.reconnection(false);
    dispatch({ type: "JOIN_FAILED", payload });
  };
  // A crashed instance holds the seat until its heartbeat key expires, so retry until then.
  const onJoinRejected = (payload: EventRejectedPayload) => {
    const parsed = eventRejectedPayloadSchema.safeParse(payload).data;
    const isSeatHeld =
      parsed?.code === JOIN_REJECTION_CODES.SESSION_ACTIVE && lastJoin === "with_token";
    if (!isSeatHeld) {
      if (parsed?.code === JOIN_REJECTION_CODES.ROOM_NOT_FOUND) failJoin({ kind: "not_found" });
      else if (
        parsed?.code === JOIN_REJECTION_CODES.RATE_LIMITED &&
        parsed.retryAfterSeconds !== undefined
      )
        failJoin({ kind: "rate_limited", retryAfterSeconds: parsed.retryAfterSeconds });
      else failJoin({ kind: "unavailable" });
      return;
    }
    if (joinRetry.schedule()) {
      dispatch({ type: "JOIN_RETRYING" });
      return;
    }
    dispatch({ type: "JOIN_RETRY_EXHAUSTED", payload: { reason: payload.reason } });
  };

  return {
    onConnect: sendJoin,
    onRoomFull: () => failJoin({ kind: "full" }),
    onDisconnect: () => {
      clearJoinMarker(socket);
      delete (socket as MarkedSocket)[SEATED_MARKER];
    },
    onUserJoined: (payload) => {
      joinRetry.stop();
      // Only this user's own join carries a token. It always applies, and keeps the order.
      const isStale = order.recordChange(payload, ["users"]);
      if (isStale && !payload.reconnectToken) return;
      recordAdded(payload.userId, payload);
      if (payload.reconnectToken) {
        if (socket.id) (socket as MarkedSocket)[SEATED_MARKER] = socket.id;
        ownUserId = payload.userId;
        hintConsentSeconds =
          userJoinedPayloadSchema.shape.hintConsentSeconds.safeParse(payload.hintConsentSeconds)
            .data ?? 30;
        ownRole = userJoinedPayloadSchema.shape.role.safeParse(payload.role).data ?? null;
      }
      storeSessionValue(
        payload.reconnectToken,
        roomTokenKey("reconnectToken", roomCode),
        logSessionPersistFailure,
      );
      storeSessionValue(
        payload.yjsToken,
        roomTokenKey("yjsToken", roomCode),
        logSessionPersistFailure,
      );
      // An invalid or missing import flag leaves import off.
      const isImportEnabled =
        userJoinedPayloadSchema.shape.isImportEnabled.safeParse(payload.isImportEnabled).data ===
        true;
      const joined = { ...payload, isImportEnabled, hintConsentSeconds };
      // A new seat taken by someone else is announced once. A reconnect, a sync or the
      // person's own join is not (R-13). An invalid name gives no notice (R-11).
      const isArrival =
        userJoinedPayloadSchema.shape.isArrival.safeParse(payload.isArrival).data === true;
      if (!payload.reconnectToken && isArrival) {
        const name = displayNameSchema.safeParse(payload.displayName);
        if (name.success) notify({ kind: "info", text: `${name.data} joined the room` });
      }
      if (joinAckDelayMs <= 0) {
        dispatch({ type: "USER_JOINED", payload: joined });
        return;
      }

      const timer = window.setTimeout(() => {
        pendingTimers.delete(timer);
        dispatch({ type: "USER_JOINED", payload: joined });
      }, joinAckDelayMs);
      pendingTimers.add(timer);
    },
    onUserLeft: (payload) => {
      if (order.recordChange(payload, ["users"])) return;
      dispatch({ type: "USER_LEFT", payload });
    },
    onUserDeparted: (payload) => {
      const departed = parseServerPayload(
        userDepartedPayloadSchema,
        payload,
        checkFor(SocketEvents.USER_DEPARTED),
      );
      if (!departed) return;
      notify({ kind: "info", text: `${departed.displayName} left the room` });
      // An older sync must not bring the person back; it skips the users list after this.
      order.recordChange(departed, ["users"]);
      const version = stateVersionOf(departed);
      const lastAdded = addedAt.get(departed.userId);
      // A newer event listed this user again, so the departure is out of date (AC-M13b).
      if (version !== undefined && lastAdded !== undefined && lastAdded > version) return;
      addedAt.delete(departed.userId);
      dispatch({ type: "USER_REMOVED", payload: { userId: departed.userId } });
    },
    onRoomSync: (payload) => {
      const { skipped, customTestCases } = order.acceptSync(payload);
      if (skipped.length > 0) {
        void logger.debug({
          event: CLIENT_LOG_EVENTS.CLIENT_ROOM_SYNC_STALE_IGNORED,
          roomCode,
          socketId: socket.id,
          context: { state_version: stateVersionOf(payload), skipped_fields: skipped },
        });
      }
      if (skipped.length === SYNC_FIELDS.length) return;
      if (!skipped.includes("users")) {
        for (const user of payload.users) recordAdded(user.id, payload);
      }
      // Names from another client are checked before they're shown.
      const executionStartedBy = executionStartedBySchema.safeParse(
        payload.executionStartedBy ?? null,
      ).data;
      // Absent or invalid means not shown (R-1).
      const isSolutionShown =
        isSolutionShownSchema.safeParse(payload.isSolutionShown).data === true;
      // Absent or invalid keeps the list the client has (R-1).
      const hintTexts = hintTextsSchema.safeParse(payload.hintTexts).data;
      dispatch({
        type: "ROOM_SYNC",
        payload: {
          ...payload,
          customTestCases,
          executionStartedBy: executionStartedBy ?? null,
          isSolutionShown,
          hintTexts,
          hintRequestExpiresInMs: hintRequestExpiresInMsSchema.safeParse(
            payload.hintRequestExpiresInMs,
          ).data,
        },
        skipped,
      });
      if (skipped.includes("executionInProgress")) return;
      lockTimer.arm(payload.executionInProgress ? payload.executionStaleInMs : undefined);
    },
    onExecutionStarted: (payload) => {
      const started = parseServerPayload(
        executionStartedPayloadSchema,
        payload,
        checkFor(SocketEvents.EXECUTION_STARTED),
      );
      if (!started || order.recordChange(started, RUN_FIELDS)) return;
      lockTimer.arm(started.executionStaleInMs);
      dispatch({ type: "EXECUTION_STARTED", payload: started });
    },
    onExecutionRenewed: (payload) => {
      const renewed = parseServerPayload(
        executionRenewedPayloadSchema,
        payload,
        checkFor(SocketEvents.EXECUTION_RENEWED),
      );
      // An older renewal would move a newer run's unlock time.
      if (!renewed || order.isStale(renewed, RUN_FIELDS)) return;
      lockTimer.arm(renewed.executionStaleInMs);
    },
    onExecutionResult: (payload) => {
      // An older result is still shown, unless it's for a problem a switch replaced.
      if (order.isBeforeProblemChange(payload)) return;
      const isStale = order.recordChange(payload, RUN_FIELDS);
      if (!isStale) lockTimer.clear();
      // The result is kept for display, so it doesn't keep the version.
      const { stateVersion: _stateVersion, ...result } = payload;
      dispatch({ type: "EXECUTION_RESULT", payload: result, isStale });
    },
    onExecutionError: (payload) => {
      const isStale = order.recordChange(payload, RUN_FIELDS);
      // The newer run's timer still applies.
      if (!isStale && payload.isRunStillActive !== true) lockTimer.clear();
      dispatch({ type: "EXECUTION_ERROR", payload, isStale });
    },
    onHintPending: (payload) => {
      // Older instances send no duration. They still need an answer.
      const pending = hintPendingPayloadSchema.safeParse({
        ...payload,
        expiresInMs: payload?.expiresInMs ?? 0,
      }).data;
      if (!pending || order.recordChange(pending, ["pendingHintRequest", "hintRequestExpiresInMs"]))
        return;
      const announce =
        pending.requestedBy !== ownUserId && pending.requestId !== lastAnnouncedHintRequestId;
      if (announce) lastAnnouncedHintRequestId = pending.requestId;
      dispatch({ type: "HINT_PENDING", payload: pending, announce });
    },
    onHintChunk: (payload) => {
      dispatch({ type: "HINT_CHUNK", payload });
    },
    onHintDone: (payload) => {
      // The state at the hint's own version already counts it.
      const isStale = order.recordChange(payload, HINT_DONE_FIELDS, { isSameVersionStale: true });
      dispatch({ type: "HINT_DONE", payload, isStale });
    },
    onHintDenied: (payload) => {
      const isStale = order.recordChange(payload, HINT_REQUEST_FIELDS);
      dispatch({ type: "HINT_DENIED", isStale });
      const expired = hintDeniedPayloadSchema.safeParse(payload).data?.reason === "expired";
      const duration = hintConsentSeconds === 1 ? "1 second" : `${hintConsentSeconds} seconds`;
      notify({
        kind: "info",
        text: expired
          ? `Your partner didn't answer in ${duration}. You can ask again.`
          : "Your partner declined the hint.",
      });
    },
    onEventRejected: (payload) => {
      void logger.warn({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_EVENT_REJECTED,
        roomCode,
        socketId: socket.id,
        context: {
          rejected_event: payload.event,
          // An active run refusal includes the other participant's display name.
          reason: / is already (?:running|submitting) the code\.$/.test(payload.reason)
            ? "run_active"
            : payload.reason,
        },
      });
      if (payload.event === SocketEvents.USER_JOIN) {
        onJoinRejected(payload);
        return;
      }
      dispatch({ type: "EVENT_REJECTED", payload });
    },
    onProblemLoaded: (received) => {
      const payload = withPublicProblem(received);
      const { skipped, customTestCases } = order.acceptLoad(payload);
      // Only a real pick carries the picker. A different problem shown now means it's old news.
      // A sync that arrived first may already show this problem, which is still this pick.
      const shownId = order.shownProblemId();
      const isOtherProblemShown = shownId !== null && shownId !== payload.problem.id;
      const pickText = isOtherProblemShown ? null : pickNoticeText(payload);
      dispatch({ type: "PROBLEM_LOADED", payload, skipped, customTestCases, isPick: !!pickText });
      if (pickText) notify({ kind: "info", text: pickText });
    },
    onProblemError: (payload) => {
      dispatch({ type: "PROBLEM_ERROR", payload });
    },
    onImportStatus: (payload) => {
      if (payload.status === "failed") {
        void logger.error({
          event: CLIENT_LOG_EVENTS.CLIENT_PROBLEM_IMPORT_FAILED,
          roomCode,
          socketId: socket.id,
          context: {
            message: payload.message ?? "Problem import failed.",
            retry_after_seconds: payload.retryAfterSeconds,
          },
        });
      }
      dispatch({ type: "IMPORT_STATUS", payload });
    },
    onHintError: (payload) => {
      void logger.error({
        event: CLIENT_LOG_EVENTS.CLIENT_HINT_FAILED,
        roomCode,
        socketId: socket.id,
        context: {
          message: payload.message,
        },
      });
      const isStale = order.recordChange(payload, HINT_REQUEST_FIELDS);
      dispatch({ type: "HINT_ERROR", payload, isStale });
    },
    onTestcaseAdded: (payload) => {
      if (order.recordTestCaseAdded(payload)) return;
      dispatch({ type: "TESTCASE_ADDED", payload });
    },
    onTestcaseError: (payload) => {
      void logger.error({
        event: CLIENT_LOG_EVENTS.CLIENT_TESTCASE_FAILED,
        roomCode,
        socketId: socket.id,
        context: {
          message: payload.message,
        },
      });
      dispatch({ type: "TESTCASE_ERROR", payload });
    },
    onSolutionRevealed: (payload) => {
      const revealed = parseServerPayload(
        solutionRevealedPayloadSchema,
        payload,
        checkFor(SocketEvents.SOLUTION_REVEALED),
      );
      // One for a problem a switch replaced is old news.
      if (!revealed || order.isBeforeProblemChange(revealed)) return;
      const isStale = order.recordChange(revealed, ["isSolutionShown"]);
      dispatch({ type: "SOLUTION_REVEALED", payload: revealed, ...(isStale ? { isStale } : {}) });
      // The server only sends this to the room when the interviewer shows it now, and the
      // reducer drops one for a problem not shown. The interviewer gets no notice (AC-XD6).
      const shownId = order.shownProblemId();
      const isForShownProblem =
        revealed.problemId === undefined || shownId === null || revealed.problemId === shownId;
      if (isForShownProblem && ownRole !== "interviewer") {
        notify({ kind: "info", text: "The interviewer showed the solution" });
      }
    },
    onRoomClosed: (payload) => {
      const closed = parseServerPayload(
        roomClosedPayloadSchema,
        payload,
        checkFor(SocketEvents.ROOM_CLOSED),
      );
      if (!closed) return;
      // The room is gone; each retry would only be refused.
      socket.io.reconnection(false);
      joinRetry.stop();
      lockTimer.clear();
      dispatch({ type: "ROOM_CLOSED", payload: closed });
    },
    onYjsTokenRotated: (payload) => {
      storeSessionValue(
        payload.yjsToken,
        roomTokenKey("yjsToken", roomCode),
        logSessionPersistFailure,
      );
      dispatch({ type: "YJS_TOKEN_ROTATED" });
    },
    onInterviewerState: (payload) => {
      // The transcript must carry each message's author and problem.
      const state = parseServerPayload(
        interviewerStatePayloadSchema,
        payload,
        checkFor(SocketEvents.INTERVIEWER_STATE),
      );
      if (!state) return;
      if (order.recordChange(state, INTERVIEWER_FIELDS)) return;
      order.recordAiEnabled(state, state.enabled);
      const isUnversioned = stateVersionOf(state) === undefined;
      dispatch({ type: "INTERVIEWER_STATE", payload: state, isUnversioned });
    },
    onInterviewerHistory: (payload) => {
      // The join's replay of the chat: no notice, no announcement and no unread count (R-22).
      const history = parseServerPayload(
        interviewerHistoryPayloadSchema,
        payload,
        checkFor(SocketEvents.INTERVIEWER_HISTORY),
      );
      // Older than the room state that last turned the AI on or off (AC-M5d).
      if (!history || order.isBeforeAiToggle(history)) return;
      dispatch({ type: "INTERVIEWER_HISTORY", payload: history });
    },
    onInterviewerMessage: (payload) => {
      // A message without its author or problem can't be shown.
      const message = parseServerPayload(
        interviewerMessageSchema,
        payload,
        checkFor(SocketEvents.INTERVIEWER_MESSAGE),
      );
      if (!message) return;
      dispatch({ type: "INTERVIEWER_MESSAGE", payload: message });
    },
    onInterviewerError: (payload) => {
      void logger.warn({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_EVENT_REJECTED,
        roomCode,
        socketId: socket.id,
        context: {
          rejected_event: "interviewer",
          reason: payload.message,
        },
      });
      dispatch({ type: "INTERVIEWER_ERROR", payload });
    },
    onInterviewEnded: (payload) => {
      // Room state carries the end. The end is never undone and is sent once, so no version
      // check (AC-M16d).
      const ended = parseServerPayload(
        interviewEndedPayloadSchema,
        payload,
        checkFor(SocketEvents.INTERVIEW_ENDED),
      );
      if (!ended) return;
      notify({ kind: "info", text: `${ended.endedBy} ended the interview` });
    },
    onInterviewTargetChanged: (payload) => {
      // Room state carries the target; an event older than it is old news (AC-L50b).
      const changed = parseServerPayload(
        interviewTargetChangedPayloadSchema,
        payload,
        checkFor(SocketEvents.INTERVIEW_TARGET_CHANGED),
      );
      if (!changed || order.isStale(changed, ["interviewTargetMinutes"])) return;
      notify({ kind: "info", text: `${changed.setBy} set the target to ${changed.minutes} min` });
    },
    onScorecardPending: () => {
      dispatch({ type: "SCORECARD_PENDING" });
    },
    onScorecardReady: (payload) => {
      const card = parseServerPayload(
        scorecardSchema,
        payload,
        checkFor(SocketEvents.SCORECARD_READY),
      );
      if (!card) {
        dispatch({
          type: "INTERVIEWER_ERROR",
          payload: { message: "The scorecard couldn't be shown." },
        });
        return;
      }
      dispatch({ type: "SCORECARD_READY", payload: card });
    },
    cleanup: () => {
      joinRetry.stop();
      lockTimer.clear();
      for (const timer of pendingTimers) {
        window.clearTimeout(timer);
      }
      pendingTimers.clear();
    },
  };
}

export function bindSocketHandlers(socket: Socket, handlers: RoomSocketHandlers) {
  socket.on("connect", handlers.onConnect);
  socket.on(SocketEvents.ROOM_FULL, handlers.onRoomFull);
  socket.on("disconnect", handlers.onDisconnect);
  socket.on(SocketEvents.USER_JOINED, handlers.onUserJoined);
  socket.on(SocketEvents.USER_LEFT, handlers.onUserLeft);
  socket.on(SocketEvents.USER_DEPARTED, handlers.onUserDeparted);
  socket.on(SocketEvents.ROOM_SYNC, handlers.onRoomSync);
  socket.on(SocketEvents.EXECUTION_STARTED, handlers.onExecutionStarted);
  socket.on(SocketEvents.EXECUTION_RENEWED, handlers.onExecutionRenewed);
  socket.on(SocketEvents.EXECUTION_RESULT, handlers.onExecutionResult);
  socket.on(SocketEvents.EXECUTION_ERROR, handlers.onExecutionError);
  socket.on(SocketEvents.HINT_PENDING, handlers.onHintPending);
  socket.on(SocketEvents.HINT_CHUNK, handlers.onHintChunk);
  socket.on(SocketEvents.HINT_DONE, handlers.onHintDone);
  socket.on(SocketEvents.HINT_DENIED, handlers.onHintDenied);
  socket.on(SocketEvents.EVENT_REJECTED, handlers.onEventRejected);
  socket.on(SocketEvents.PROBLEM_LOADED, handlers.onProblemLoaded);
  socket.on(SocketEvents.PROBLEM_ERROR, handlers.onProblemError);
  socket.on(SocketEvents.PROBLEM_IMPORT_STATUS, handlers.onImportStatus);
  socket.on(SocketEvents.HINT_ERROR, handlers.onHintError);
  socket.on(SocketEvents.TESTCASE_ADDED, handlers.onTestcaseAdded);
  socket.on(SocketEvents.TESTCASE_ERROR, handlers.onTestcaseError);
  socket.on(SocketEvents.SOLUTION_REVEALED, handlers.onSolutionRevealed);
  socket.on(SocketEvents.ROOM_CLOSED, handlers.onRoomClosed);
  socket.on(SocketEvents.YJS_TOKEN_ROTATED, handlers.onYjsTokenRotated);
  socket.on(SocketEvents.INTERVIEWER_STATE, handlers.onInterviewerState);
  socket.on(SocketEvents.INTERVIEWER_HISTORY, handlers.onInterviewerHistory);
  socket.on(SocketEvents.INTERVIEWER_MESSAGE, handlers.onInterviewerMessage);
  socket.on(SocketEvents.INTERVIEWER_ERROR, handlers.onInterviewerError);
  socket.on(SocketEvents.INTERVIEW_ENDED, handlers.onInterviewEnded);
  socket.on(SocketEvents.INTERVIEW_TARGET_CHANGED, handlers.onInterviewTargetChanged);
  socket.on(SocketEvents.SCORECARD_PENDING, handlers.onScorecardPending);
  socket.on(SocketEvents.SCORECARD_READY, handlers.onScorecardReady);

  return () => {
    socket.off("connect", handlers.onConnect);
    socket.off(SocketEvents.ROOM_FULL, handlers.onRoomFull);
    socket.off("disconnect", handlers.onDisconnect);
    socket.off(SocketEvents.USER_JOINED, handlers.onUserJoined);
    socket.off(SocketEvents.USER_LEFT, handlers.onUserLeft);
    socket.off(SocketEvents.USER_DEPARTED, handlers.onUserDeparted);
    socket.off(SocketEvents.ROOM_SYNC, handlers.onRoomSync);
    socket.off(SocketEvents.EXECUTION_STARTED, handlers.onExecutionStarted);
    socket.off(SocketEvents.EXECUTION_RENEWED, handlers.onExecutionRenewed);
    socket.off(SocketEvents.EXECUTION_RESULT, handlers.onExecutionResult);
    socket.off(SocketEvents.EXECUTION_ERROR, handlers.onExecutionError);
    socket.off(SocketEvents.HINT_PENDING, handlers.onHintPending);
    socket.off(SocketEvents.HINT_CHUNK, handlers.onHintChunk);
    socket.off(SocketEvents.HINT_DONE, handlers.onHintDone);
    socket.off(SocketEvents.HINT_DENIED, handlers.onHintDenied);
    socket.off(SocketEvents.EVENT_REJECTED, handlers.onEventRejected);
    socket.off(SocketEvents.PROBLEM_LOADED, handlers.onProblemLoaded);
    socket.off(SocketEvents.PROBLEM_ERROR, handlers.onProblemError);
    socket.off(SocketEvents.PROBLEM_IMPORT_STATUS, handlers.onImportStatus);
    socket.off(SocketEvents.HINT_ERROR, handlers.onHintError);
    socket.off(SocketEvents.TESTCASE_ADDED, handlers.onTestcaseAdded);
    socket.off(SocketEvents.TESTCASE_ERROR, handlers.onTestcaseError);
    socket.off(SocketEvents.SOLUTION_REVEALED, handlers.onSolutionRevealed);
    socket.off(SocketEvents.ROOM_CLOSED, handlers.onRoomClosed);
    socket.off(SocketEvents.YJS_TOKEN_ROTATED, handlers.onYjsTokenRotated);
    socket.off(SocketEvents.INTERVIEWER_STATE, handlers.onInterviewerState);
    socket.off(SocketEvents.INTERVIEWER_HISTORY, handlers.onInterviewerHistory);
    socket.off(SocketEvents.INTERVIEWER_MESSAGE, handlers.onInterviewerMessage);
    socket.off(SocketEvents.INTERVIEWER_ERROR, handlers.onInterviewerError);
    socket.off(SocketEvents.INTERVIEW_ENDED, handlers.onInterviewEnded);
    socket.off(SocketEvents.INTERVIEW_TARGET_CHANGED, handlers.onInterviewTargetChanged);
    socket.off(SocketEvents.SCORECARD_PENDING, handlers.onScorecardPending);
    socket.off(SocketEvents.SCORECARD_READY, handlers.onScorecardReady);
    handlers.cleanup?.();
  };
}

import type {
  InterviewerHistoryPayload,
  ProblemLoadedPayload,
  UserJoinedPayload,
} from "@codeshare/shared";
import { INTERVIEWER_LIMITS, SocketEvents, TIMEOUTS } from "@codeshare/shared";
import { handlerLogContext } from "../lib/handlerContext.js";
import { toPublicProblemDetail } from "../lib/publicProblem.js";
import { emitVersioned } from "../lib/stateVersion.js";
import { type JoinView, joinViewForSocket } from "../models/roomLifecycle.js";
import type { StoredInterviewerState } from "../services/interviewer/interviewerState.js";
import { problemService } from "../services/ProblemService.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

/** Reads the AI interviewer's stored state of a room. */
export interface InterviewerStateReader {
  loadState(roomCode: string): Promise<StoredInterviewerState | null>;
}

/** Sends the joined user their tokens, the room state and the active problem. */
export async function emitJoinedPayload(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  const joined: UserJoinedPayload = {
    userId: view.user.id,
    displayName: view.user.displayName,
    role: view.user.role,
    mode: view.mode,
    reconnectToken: view.user.reconnectToken,
    yjsToken: view.yjsToken,
    hintConsentSeconds: Math.ceil((context.deps.hintConsentMs ?? TIMEOUTS.HINT_CONSENT_MS) / 1000),
    isImportEnabled: context.deps.isImportEnabled ?? false,
  };
  emitVersioned(context.socket, SocketEvents.USER_JOINED, {
    ...joined,
    stateVersion: view.sync.stateVersion,
  });

  await emitRoomHydration(context, roomCode, view);
}

/**
 * Reads the room again once the socket is in the Socket.io room. A broadcast sent between the
 * seat commit and the room join missed this socket, but its change is in this read.
 */
export async function viewAfterRoomJoin(
  context: RoomHandlerContext,
  roomCode: string,
  committed: JoinView,
): Promise<JoinView | null> {
  try {
    const room = await context.store.get(roomCode);
    return room ? joinViewForSocket(room, context.socket.id) : null;
  } catch (err) {
    context.logger.warn(
      {
        event: "room_join_reread_failed",
        err,
        socket_id: context.socket.id,
        ...handlerLogContext(roomCode, context.socket),
      },
      "Could not read the room after the join; sending the committed state",
    );
    return committed;
  }
}

/** Tells the rest of the room who joined, without tokens. */
export function emitPresenceBroadcast(
  context: Pick<RoomHandlerContext, "socket" | "deps">,
  roomCode: string,
  view: JoinView,
  isArrival: boolean,
): void {
  const { socket } = context;
  const joined: UserJoinedPayload = {
    userId: view.user.id,
    displayName: view.user.displayName,
    role: view.user.role,
    mode: view.mode,
    reconnectToken: "",
    yjsToken: "",
    isImportEnabled: context.deps.isImportEnabled ?? false,
    isArrival,
  };
  emitVersioned(socket.to(roomCode), SocketEvents.USER_JOINED, {
    ...joined,
    stateVersion: view.sync.stateVersion,
  });
}

async function emitRoomHydration(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  context.socket.emit(SocketEvents.ROOM_SYNC, view.sync);
  await emitJoinProblem(context, roomCode, view);
  // Its own step: no problem picked, a missing problem or a failed load never stops it.
  await emitInterviewerHistory(context, roomCode, view);
}

/**
 * The stored state belongs to the room when it is the running session, or the ended session
 * whose transcript the next session takes (the rule of `sessionToRun`). A state from before a
 * Turn off matches neither, also after a later Start.
 */
function belongsToRoom(stored: StoredInterviewerState, view: JoinView): boolean {
  if (stored.sessionId !== null && stored.sessionId === view.interviewerSessionId) return true;
  return (
    view.interviewerEndedProblemId !== null &&
    stored.scorecard.step === "announced" &&
    stored.armedProblemId === view.interviewerEndedProblemId
  );
}

/** Sends the joining socket the room's AI chat, phase and last scorecard, when the AI is on. */
async function emitInterviewerHistory(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  const reader = context.deps.interviewerStore;
  if (!reader || !view.sync.interviewerEnabled) return;
  const { socket, logger } = context;
  let stored: StoredInterviewerState | null;
  try {
    stored = await reader.loadState(roomCode);
  } catch (err) {
    logger.warn(
      {
        event: "room_hydration_interviewer_failed",
        err,
        ...handlerLogContext(roomCode, socket),
      },
      "Could not read the AI interviewer's chat during room hydration",
    );
    return;
  }
  if (!stored || !belongsToRoom(stored, view)) return;

  // Ended or scoring reads as wrapped; in the switch window the stored state is the ended one.
  const isWrapped =
    view.sync.isInterviewerSessionEnded === true || view.sync.isScorecardPending === true;
  const payload: InterviewerHistoryPayload = {
    phase: isWrapped ? "wrapped" : stored.phase,
    transcript: stored.transcript.slice(-INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
    lastScorecard: stored.lastScorecard,
  };
  emitVersioned(socket, SocketEvents.INTERVIEWER_HISTORY, {
    ...payload,
    stateVersion: view.sync.stateVersion,
  });
}

async function emitJoinProblem(
  context: RoomHandlerContext,
  roomCode: string,
  view: JoinView,
): Promise<void> {
  const { socket, logger } = context;
  const problemId = view.sync.problemId;
  if (!problemId) {
    return;
  }

  try {
    const detail = await problemService.getById(problemId);
    if (!detail) {
      logger.warn(
        {
          event: "room_hydration_problem_missing",
          ...handlerLogContext(roomCode, socket),
          problem_id: problemId,
        },
        "Active problem could not be loaded during room hydration",
      );
      return;
    }

    const payload: ProblemLoadedPayload = {
      problem: toPublicProblemDetail(detail),
      visibleTestCases: detail.visibleTestCases,
      boilerplate: detail.boilerplate?.template ?? "",
      parameterNames: detail.boilerplate?.parameterNames ?? [],
      // The shown solution, only when the joining view says it was shown for this problem.
      ...(view.sync.isSolutionShown && detail.solution ? { solution: detail.solution } : {}),
    };
    emitVersioned(socket, SocketEvents.PROBLEM_LOADED, {
      ...payload,
      stateVersion: view.sync.stateVersion,
    });
  } catch (err) {
    logger.error(
      {
        event: "room_hydration_failed",
        err,
        ...handlerLogContext(roomCode, socket),
        problem_id: problemId,
      },
      "Failed to hydrate active problem during room join",
    );
  }
}

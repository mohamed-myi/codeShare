import type { Problem } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { handlerLogContext } from "../lib/handlerContext.js";
import { committed, emitVersioned } from "../lib/stateVersion.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";

export interface SolutionHandlerDeps {
  roomStore: RoomStore;
  findProblem: (problemId: string) => Promise<Problem | null>;
}

type RefusalReason =
  | "not_interview_mode"
  | "problem_not_selected"
  | "problem_changed"
  | "problem_not_found"
  | "solution_missing";

const REFUSAL_TEXT: Record<RefusalReason, string> = {
  not_interview_mode: "Solutions can only be revealed in interview mode.",
  problem_not_selected: "Select a problem first.",
  problem_changed: "The problem changed. Show the solution again.",
  problem_not_found: "Problem not found.",
  solution_missing: "No solution available for this problem.",
};

const FAILED_TEXT = "Failed to reveal solution. Please try again.";

/**
 * Handles: solution:reveal (interview mode, interviewer only).
 * The first reveal for the current problem is stored on the room and sent to the room. A
 * repeat for the problem already shown answers the requester only, so nobody gets a second
 * notice. Every refusal answers the requester with event:rejected.
 * Auth middleware enforces interview mode + interviewer role.
 */
export function registerSolutionHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: SolutionHandlerDeps,
): void {
  const reject = (roomCode: string, reason: RefusalReason | "failed", problemId?: string) => {
    if (reason !== "failed") {
      logger.info({
        event: "solution_reveal_rejected",
        ...handlerLogContext(roomCode, socket),
        problem_id: problemId ?? null,
        reason,
      });
    }
    socket.emit(SocketEvents.EVENT_REJECTED, {
      event: SocketEvents.SOLUTION_REVEAL,
      reason: reason === "failed" ? FAILED_TEXT : REFUSAL_TEXT[reason],
    });
  };

  socket.on(SocketEvents.SOLUTION_REVEAL, async () => {
    const roomCode = socket.data.roomCode as string;
    let room: Room | undefined;

    try {
      room = await deps.roomStore.get(roomCode);
      if (!room) {
        reject(roomCode, "failed");
        return;
      }
      if (room.mode !== "interview") {
        reject(roomCode, "not_interview_mode");
        return;
      }
      const problemId = room.problemId;
      if (!problemId) {
        reject(roomCode, "problem_not_selected");
        return;
      }

      const problem = await deps.findProblem(problemId);
      if (!problem || !problem.solution) {
        // A switch during the lookup explains a missing problem better than the lookup does.
        const current = await deps.roomStore.get(roomCode);
        if (current?.problemId !== problemId) {
          reject(roomCode, "problem_changed", problemId);
          return;
        }
        reject(roomCode, problem ? "solution_missing" : "problem_not_found", problemId);
        return;
      }
      const solution = problem.solution;

      // Already shown: nothing to store, so no commit and no room broadcast.
      if (room.isSolutionShown()) {
        answerRequester(socket, solution, problemId, room.version);
        return;
      }

      const outcome = await deps.roomStore.update(
        roomCode,
        committed((draft) => draft.showSolution(problemId)),
      );
      if (!outcome) {
        reject(roomCode, "failed");
        return;
      }
      if (outcome.value === "changed") {
        reject(roomCode, "problem_changed", problemId);
        return;
      }
      if (outcome.value === "already") {
        // A reveal that raced this one stored it first and sent the broadcast.
        answerRequester(socket, solution, problemId, outcome.stateVersion);
        return;
      }

      logger.info(
        {
          event: "solution_revealed",
          ...handlerLogContext(roomCode, socket),
          problem_id: problemId,
        },
        "Solution revealed",
      );
      emitVersioned(io.to(roomCode), SocketEvents.SOLUTION_REVEALED, {
        solution,
        problemId,
        stateVersion: outcome.stateVersion,
      });
    } catch (err) {
      logger.error(
        {
          event: "solution_reveal_failed",
          err,
          ...handlerLogContext(roomCode, socket),
          problem_id: room?.problemId ?? null,
        },
        "Failed to reveal solution",
      );
      reject(roomCode, "failed");
    }
  });
}

function answerRequester(
  socket: Socket,
  solution: string,
  problemId: string,
  stateVersion: number,
): void {
  emitVersioned(socket, SocketEvents.SOLUTION_REVEALED, { solution, problemId, stateVersion });
}

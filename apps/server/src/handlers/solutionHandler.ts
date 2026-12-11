import type { Problem, SolutionRevealedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";

export interface SolutionHandlerDeps {
  roomStore: RoomStore;
  findProblem: (problemId: string) => Promise<Problem | null>;
}

/**
 * Handles: solution:reveal (interview mode, interviewer only)
 * Fetches solution from DB and broadcasts to both users.
 * Auth middleware enforces interview mode + interviewer role.
 */
export function registerSolutionHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: SolutionHandlerDeps,
): void {
  socket.on(SocketEvents.SOLUTION_REVEAL, async () => {
    const roomCode = socket.data.roomCode as string;
    let room: Room | undefined;

    try {
      // A read-only snapshot. The reveal changes no room state.
      room = await deps.roomStore.get(roomCode);
      if (!room) return;

      if (room.mode !== "interview") {
        logger.info({
          event: "solution_reveal_rejected",
          ...handlerLogContext(roomCode, socket),
          reason: "not_interview_mode",
        });
        emitMessageEvent(
          { socket },
          SocketEvents.HINT_ERROR,
          "Solutions can only be revealed in interview mode.",
        );
        return;
      }

      if (!room.problemId) {
        logger.info({
          event: "solution_reveal_rejected",
          ...handlerLogContext(roomCode, socket),
          reason: "problem_not_selected",
        });
        emitMessageEvent({ socket }, SocketEvents.HINT_ERROR, "Select a problem first.");
        return;
      }

      const problem = await deps.findProblem(room.problemId);
      const current = await deps.roomStore.get(roomCode);
      if (current?.problemId !== room.problemId) {
        logger.info({
          event: "solution_reveal_rejected",
          ...handlerLogContext(roomCode, socket),
          problem_id: room.problemId,
          reason: "problem_changed",
        });
        emitMessageEvent(
          { socket },
          SocketEvents.HINT_ERROR,
          "The problem changed. Reveal the solution again.",
        );
        return;
      }

      if (!problem) {
        logger.warn({
          event: "solution_reveal_rejected",
          ...handlerLogContext(roomCode, socket),
          problem_id: room.problemId,
          reason: "problem_not_found",
        });
        emitMessageEvent({ socket }, SocketEvents.HINT_ERROR, "Problem not found.");
        return;
      }

      if (!problem.solution) {
        logger.info({
          event: "solution_reveal_rejected",
          ...handlerLogContext(roomCode, socket),
          problem_id: room.problemId,
          reason: "solution_missing",
        });
        emitMessageEvent(
          { socket },
          SocketEvents.HINT_ERROR,
          "No solution available for this problem.",
        );
        return;
      }

      logger.info(
        {
          event: "solution_revealed",
          ...handlerLogContext(roomCode, socket),
          problem_id: room.problemId,
        },
        "Solution revealed",
      );

      // A read, not a commit: the version of the state the reveal was checked against.
      const revealed: SolutionRevealedPayload = {
        solution: problem.solution,
        problemId: room.problemId,
        stateVersion: current.version,
      };
      io.to(roomCode).emit(SocketEvents.SOLUTION_REVEALED, revealed);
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
      emitMessageEvent(
        { socket },
        SocketEvents.HINT_ERROR,
        "Failed to reveal solution. Please try again.",
      );
    }
  });
}

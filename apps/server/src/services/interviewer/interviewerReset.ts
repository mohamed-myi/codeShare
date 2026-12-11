import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import { withStateVersion } from "../../lib/stateVersion.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { disabledStatePayload, disableInterviewerOn } from "./interviewerRoom.js";
import type { InterviewerStore } from "./interviewerStore.js";

const INTERVIEWER_RESET = "The AI interviewer stopped after an error. Turn it on again to restart.";

export interface ResetDeps {
  roomStore: Pick<RoomStore, "update">;
  store: InterviewerStore;
  io: Pick<Server, "to">;
  logger: Logger;
}

export interface ResetRequest {
  roomCode: string;
  /** The lease token, so only the holder ends the state. */
  token: string;
  reason: string;
}

/** Turns the interviewer off after its state became unusable, and tells the room. */
export async function resetInterviewer(deps: ResetDeps, request: ResetRequest): Promise<void> {
  const { logger, roomStore, store, io } = deps;
  const { roomCode, token, reason } = request;
  logger.error(
    { event: "interviewer_state_invalid", ...roomCodeLogFields(roomCode), reason },
    "Interviewer state is unusable; turning the interviewer off",
  );
  try {
    const disabled = await roomStore.update(roomCode, disableInterviewerOn);
    await store.end(roomCode, token);
    if (disabled) {
      io.to(roomCode).emit(SocketEvents.ROOM_SYNC, disabled.sync);
      const state = disabledStatePayload(disabled.interventionsUsed);
      io.to(roomCode).emit(
        SocketEvents.INTERVIEWER_STATE,
        withStateVersion(state, disabled.sync.stateVersion),
      );
    }
    io.to(roomCode).emit(SocketEvents.INTERVIEWER_ERROR, { message: INTERVIEWER_RESET });
  } catch (error) {
    logger.warn(
      {
        event: "interviewer_reset_failed",
        ...roomCodeLogFields(roomCode),
        ...redisErrorLogFields(error),
      },
      "Interviewer supervisor step failed",
    );
  }
}

import type { ExecutionError } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server, Socket } from "socket.io";
import { withStateVersion } from "./stateVersion.js";

export interface EmissionContext {
  socket: Pick<Socket, "emit">;
  io?: Pick<Server, "to">;
  roomCode?: string;
}

export type EmissionScope = "socket" | "room";

export function emitScopedEvent(
  context: EmissionContext,
  eventName: string,
  payload: object,
  scope: EmissionScope,
): void {
  if (scope === "room" && context.io && context.roomCode) {
    context.io.to(context.roomCode).emit(eventName, payload);
    return;
  }

  context.socket.emit(eventName, payload);
}

export function emitMessageEvent(
  context: EmissionContext,
  eventName: string,
  message: string,
  scope: EmissionScope = "socket",
): void {
  emitScopedEvent(context, eventName, { message }, scope);
}

export function emitExecutionError(
  context: EmissionContext,
  error: ExecutionError,
  scope: EmissionScope,
): void {
  const { errorType, message } = error;
  // Absent means false, so the flag is only sent when set.
  const payload = error.isRunStillActive
    ? { errorType, message, isRunStillActive: true }
    : { errorType, message };
  emitScopedEvent(
    context,
    SocketEvents.EXECUTION_ERROR,
    withStateVersion(payload, error.stateVersion),
    scope,
  );
}

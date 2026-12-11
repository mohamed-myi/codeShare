import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import type { ZodType } from "zod";
import type { BrowserLogInput } from "../lib/logger.ts";

export interface ServerPayloadCheck {
  logger: { warn: (entry: BrowserLogInput) => Promise<void> | void };
  roomCode: string | undefined;
  socket: Socket;
  socketEvent: string;
}

/** Parses a server event payload. Logs a warning and returns null when it doesn't match. */
export function parseServerPayload<T>(
  schema: ZodType<T>,
  payload: unknown,
  check: ServerPayloadCheck,
): T | null {
  const parsed = schema.safeParse(payload);
  if (parsed.success) return parsed.data;
  void check.logger.warn({
    event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_PAYLOAD_INVALID,
    roomCode: check.roomCode,
    socketId: check.socket.id,
    context: { socket_event: check.socketEvent },
  });
  return null;
}

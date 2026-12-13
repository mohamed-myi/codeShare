import { type RoomLeaveAck, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type { RoomStore } from "../models/RoomStore.js";
import { handleDisconnect, handleRoomLeave } from "./roomDisconnectHandler.js";
import {
  handleUserJoin,
  type RoomHandlerContext,
  type RoomHandlerDeps,
} from "./roomHandlerCore.js";

/**
 * Handles: user:join, room:leave, disconnect
 * Manages slot assignment, reconnect token validation, grace periods.
 */
export function registerRoomHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  store: RoomStore,
  deps: RoomHandlerDeps,
): void {
  const context: RoomHandlerContext = { io, socket, logger, store, deps };

  socket.on(SocketEvents.USER_JOIN, async (rawPayload: unknown) => {
    await handleUserJoin(context, rawPayload);
  });

  socket.on(SocketEvents.ROOM_LEAVE, async (...args: unknown[]) => {
    // socket.io passes the client's ack as the last argument, when the client asked for one.
    const last = args.at(-1);
    const ack = typeof last === "function" ? (last as (reply: RoomLeaveAck) => void) : undefined;
    await handleRoomLeave(context, ack);
  });

  socket.on("disconnect", () => {
    const released = handleDisconnect(context);
    deps.disconnectWork?.track(released);
  });
}

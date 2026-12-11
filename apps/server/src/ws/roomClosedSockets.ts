import { type EventRejectedPayload, SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";

export const ROOM_CLOSED_REASON = "This room has closed.";

/**
 * Local cleanup for a destroyed room: tells this instance's sockets in it why, then
 * disconnects them. Other instances do the same when the destroy notice reaches them.
 */
export function closeRoomSockets(io: Server, roomCode: string): void {
  const payload: EventRejectedPayload = {
    event: SocketEvents.USER_JOIN,
    reason: ROOM_CLOSED_REASON,
  };
  io.local.to(roomCode).emit(SocketEvents.EVENT_REJECTED, payload);
  io.local.in(roomCode).disconnectSockets(true);
}

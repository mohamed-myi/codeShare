import { type EventRejectedPayload, type RoomClosedPayload, SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";

export const ROOM_CLOSED_REASON = "This room has closed.";

/**
 * Local cleanup for a destroyed room: tells this instance's sockets in it why, then
 * disconnects them. Other instances do the same when the destroy notice reaches them.
 */
export function closeRoomSockets(io: Server, roomCode: string): void {
  const closed: RoomClosedPayload = { reason: ROOM_CLOSED_REASON };
  // For clients built before ROOM_CLOSED existed.
  const rejected: EventRejectedPayload = {
    event: SocketEvents.USER_JOIN,
    reason: ROOM_CLOSED_REASON,
  };
  const sockets = io.local.to(roomCode);
  sockets.emit(SocketEvents.ROOM_CLOSED, closed);
  sockets.emit(SocketEvents.EVENT_REJECTED, rejected);
  io.local.in(roomCode).disconnectSockets(true);
}

import { roomLeaveAckSchema, SocketEvents } from "@codeshare/shared";
import { useCallback, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getBrowserLogger } from "../lib/logger.ts";
import { clearRoomTokens } from "../lib/roomTokens.ts";
import { useNotify } from "../providers/NoticeProvider.tsx";
import {
  clearJoinMarker,
  createSessionPersistFailureLogger,
  emitJoin,
  isOwnJoinComplete,
} from "../providers/roomSocketBindings.ts";
import { useSocket } from "./useSocket.ts";

/** How long a leave waits for the server's ack before the page moves Home anyway. */
export const LEAVE_ACK_TIMEOUT_MS = 2000;

export const LEAVE_FAILED_MESSAGE = "Couldn't leave the room. Try again.";

/**
 * Returns a function that tells the server this person left, then moves Home.
 * The page changes only after the server acks the leave or the wait times out,
 * so the leave is not lost when leaving the room closes the socket. A refused leave
 * keeps the person in the room (AC-XA7).
 */
export function useLeaveRoom(): () => void {
  const { socket, connected } = useSocket();
  const { roomCode } = useParams<{ roomCode: string }>();
  const navigate = useNavigate();
  const notify = useNotify();
  const isLeavingRef = useRef(false);

  return useCallback(() => {
    if (isLeavingRef.current) return;
    isLeavingRef.current = true;
    const goHome = () => navigate("/");

    // A closed socket can't deliver the leave; the seat is held for the grace period (AC-H2k).
    if (!socket || !connected) {
      goHome();
      return;
    }

    // No reconnect and no new join until the leave's answer arrives (AC-H2i).
    socket.io.reconnection(false);
    socket
      .timeout(LEAVE_ACK_TIMEOUT_MS)
      .emit(SocketEvents.ROOM_LEAVE, (err: unknown, reply: unknown) => {
        const ack = err ? null : roomLeaveAckSchema.safeParse(reply).data;
        // A timeout or an unreadable answer moves Home as before; only a refusal stays.
        if (ack?.ok !== false) {
          if (ack?.ok) clearRoomTokens(roomCode);
          goHome();
          return;
        }
        socket.io.reconnection(true);
        isLeavingRef.current = false;
        notify({ kind: "error", text: LEAVE_FAILED_MESSAGE });
        if (!socket.connected) {
          socket.connect();
          return;
        }
        // A join sent right after a reconnect can be dropped while the leave was being
        // recorded, so the page sends it again. A seated socket's repeat join is a duplicate.
        if (isOwnJoinComplete(socket)) return;
        const logger = getBrowserLogger();
        clearJoinMarker(socket);
        emitJoin({
          socket,
          roomCode,
          logger,
          logSessionPersistFailure: createSessionPersistFailureLogger({ logger, roomCode, socket }),
        });
      });
  }, [socket, connected, navigate, notify, roomCode]);
}

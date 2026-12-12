import { SocketEvents } from "@codeshare/shared";
import { useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useSocket } from "./useSocket.ts";

/** How long a leave waits for the server's ack before the page moves Home anyway. */
export const LEAVE_ACK_TIMEOUT_MS = 2000;

/**
 * Returns a function that tells the server this person left, then moves Home.
 * The page changes only after the server acks the leave or the wait times out,
 * so the leave is not lost when leaving the room closes the socket.
 */
export function useLeaveRoom(): () => void {
  const { socket, connected } = useSocket();
  const navigate = useNavigate();
  const isLeavingRef = useRef(false);

  return useCallback(() => {
    if (isLeavingRef.current) return;
    isLeavingRef.current = true;
    const goHome = () => navigate("/");

    // A closed socket can't deliver the leave; the server's disconnect handling covers it.
    if (!socket || !connected) {
      goHome();
      return;
    }

    // The ack (or the timeout error) only signals that the wait is over; either way the person leaves.
    socket.timeout(LEAVE_ACK_TIMEOUT_MS).emit(SocketEvents.ROOM_LEAVE, goHome);
  }, [socket, connected, navigate]);
}

import { type HintResponsePayload, SocketEvents } from "@codeshare/shared";
import { useSocket } from "./useSocket.ts";

export function useHints() {
  const { socket } = useSocket();

  function requestHint() {
    socket?.emit(SocketEvents.HINT_REQUEST);
  }

  function approveHint(requestId: string) {
    socket?.emit(SocketEvents.HINT_APPROVE, { requestId } satisfies HintResponsePayload);
  }

  function denyHint(requestId: string) {
    socket?.emit(SocketEvents.HINT_DENY, { requestId } satisfies HintResponsePayload);
  }

  return { requestHint, approveHint, denyHint };
}

import { createContext, type Dispatch, type ReactNode, useEffect, useReducer, useRef } from "react";
import { useParams } from "react-router-dom";
import { useSocket } from "../hooks/useSocket.ts";
import { getBrowserLogger } from "../lib/logger.ts";
import {
  type ClientRoomState,
  initialRoomState,
  type RoomAction,
  roomReducer,
} from "../reducers/roomReducer.ts";
import { useNotify } from "./NoticeProvider.tsx";
import {
  bindSocketHandlers,
  clearJoinMarker,
  createRoomSocketHandlers,
  createSessionPersistFailureLogger,
} from "./roomSocketBindings.ts";

interface RoomContextValue {
  state: ClientRoomState;
  dispatch: Dispatch<RoomAction>;
  retryJoin: () => void;
}

export const RoomContext = createContext<RoomContextValue | null>(null);

export function RoomProvider({ children }: { children: ReactNode }) {
  const { socket, reconnect } = useSocket();
  const join = useRef<(() => void) | null>(null);
  const { roomCode } = useParams<{ roomCode: string }>();
  const [state, dispatch] = useReducer(roomReducer, initialRoomState);
  const notify = useNotify();

  useEffect(() => {
    if (!socket) return;

    const logger = getBrowserLogger();
    const logSessionPersistFailure = createSessionPersistFailureLogger({
      logger,
      roomCode,
      socket,
    });
    const handlers = createRoomSocketHandlers({
      dispatch,
      notify,
      logger,
      roomCode,
      socket,
      logSessionPersistFailure,
    });
    const unbindHandlers = bindSocketHandlers(socket, handlers);

    join.current = handlers.onConnect;
    if (socket.connected) handlers.onConnect();
    return () => {
      join.current = null;
      unbindHandlers();
    };
  }, [roomCode, socket, notify]);

  const retryJoin = () => {
    if (!socket) return;
    dispatch({ type: "JOIN_RETRY" });
    socket.io.reconnection(true);
    clearJoinMarker(socket);
    if (socket.connected) join.current?.();
    else reconnect();
  };
  return <RoomContext value={{ state, dispatch, retryJoin }}>{children}</RoomContext>;
}

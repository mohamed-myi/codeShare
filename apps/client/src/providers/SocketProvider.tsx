import {
  CLIENT_LOG_EVENTS,
  type ConnectRefusalData,
  connectRefusalDataSchema,
  SocketEvents,
} from "@codeshare/shared";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { io, type Socket } from "socket.io-client";
import { notifyAccessRequired } from "../lib/accessEvents.ts";
import { getBrowserLogger } from "../lib/logger.ts";
import { getRealtimeHttpBase } from "../lib/realtimeUrl.ts";

interface SocketContextValue {
  socket: Socket | null;
  connected: boolean;
  connectionError: string | null;
  connectionRefusal: ConnectRefusalData | null;
  reconnect: () => void;
}

const SocketContext = createContext<SocketContextValue>({
  socket: null,
  connected: false,
  connectionError: null,
  connectionRefusal: null,
  reconnect: () => {},
});

export function useSocketContext(): SocketContextValue {
  return useContext(SocketContext);
}

export function SocketProvider({ children }: { children: ReactNode }) {
  const { roomCode } = useParams<{ roomCode: string }>();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectionRefusal, setConnectionRefusal] = useState<ConnectRefusalData | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  useEffect(() => {
    if (!roomCode) return;

    const normalizedRoomCode = roomCode.toLowerCase();
    const logger = getBrowserLogger();
    const s = io(getRealtimeHttpBase(), {
      path: "/ws/socket",
      // The server only serves websocket, so every request stays on one instance.
      transports: ["websocket"],
      autoConnect: true,
      withCredentials: true,
      query: { roomCode: normalizedRoomCode },
    });
    setSocket(s);

    let lastSocketId: string | undefined;
    const handleConnect = () => {
      lastSocketId = s.id;
      setConnected(true);
      setConnectionError(null);
      setConnectionRefusal(null);
      void logger.info({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_CONNECTED,
        roomCode: normalizedRoomCode,
        socketId: s.id,
      });
    };
    const handleDisconnect = () => {
      setConnected(false);
      void logger.warn({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_DISCONNECTED,
        roomCode: normalizedRoomCode,
        socketId: lastSocketId,
      });
    };
    const handleConnectError = (error: Error) => {
      setConnected(false);
      if (s.active === false) {
        const refusal = connectRefusalDataSchema.safeParse("data" in error ? error.data : undefined)
          .data ?? { code: "unavailable" as const };
        if (refusal.code === "access_required") notifyAccessRequired();
        else setConnectionRefusal(refusal);
      } else setConnectionError(error.message);
      void logger.error({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_CONNECT_FAILED,
        roomCode: normalizedRoomCode,
        error,
      });
    };
    const handleAccessRequired = (payload: { reason?: string }) => {
      notifyAccessRequired(payload);
    };

    s.on("connect", handleConnect);
    s.on("disconnect", handleDisconnect);
    s.on("connect_error", handleConnectError);
    s.on(SocketEvents.ACCESS_REQUIRED, handleAccessRequired);

    return () => {
      s.off("connect", handleConnect);
      s.off("disconnect", handleDisconnect);
      s.off("connect_error", handleConnectError);
      s.off(SocketEvents.ACCESS_REQUIRED, handleAccessRequired);
      s.disconnect();
      setSocket(null);
      setConnected(false);
      setConnectionError(null);
      setConnectionRefusal(null);
    };
  }, [roomCode]);

  const reconnect = () => {
    setConnectionRefusal(null);
    setConnectionError(null);
    socket?.connect();
  };
  return (
    <SocketContext value={{ socket, connected, connectionError, connectionRefusal, reconnect }}>
      {children}
    </SocketContext>
  );
}

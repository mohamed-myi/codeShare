import { AlertTriangle, Clock, DoorClosed, WifiOff } from "lucide-react";
import { Link, Navigate, Outlet, useParams } from "react-router-dom";
import { Header } from "../components/Header.tsx";
import { RoomErrorBoundary } from "../components/RoomErrorBoundary.tsx";
import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { RoomProvider } from "../providers/RoomProvider.tsx";
import { SocketProvider } from "../providers/SocketProvider.tsx";
import { YjsProvider } from "../providers/YjsProvider.tsx";

export function RoomSessionPage() {
  const { roomCode } = useParams<{ roomCode: string }>();
  const displayName = sessionStorage.getItem("displayName")?.trim();

  if (!roomCode) {
    return <Navigate to="/" replace />;
  }

  if (!displayName) {
    return <Navigate to={`/room/${roomCode}`} replace />;
  }

  return (
    <RoomErrorBoundary key={roomCode}>
      <SocketProvider key={`socket-${roomCode}`}>
        <RoomProvider>
          <YjsProvider key={`yjs-${roomCode}`}>
            <RoomSessionLayout />
          </YjsProvider>
        </RoomProvider>
      </SocketProvider>
    </RoomErrorBoundary>
  );
}

function RoomSessionLayout() {
  const { state } = useRoom();
  const { connected } = useSocket();

  return (
    <div className="app-screen flex h-screen flex-col bg-[var(--color-bg-primary)]">
      <Header
        roomCode={state.roomCode}
        mode={state.mode}
        users={state.users}
        connected={connected}
        isRoomClosed={state.roomClosed}
        currentUserId={state.currentUserId}
      />
      <main className="flex min-h-0 flex-1 flex-col">
        <RoomBanners />
        <Outlet />
      </main>
    </div>
  );
}

const ROOM_CLOSED_FALLBACK = "This room has closed.";

function RoomBanners() {
  const { state } = useRoom();
  const { connected, connectionError } = useSocket();
  const connectedCount = state.users.filter((u) => u.connected).length;
  const bannerError = connectionError ?? state.lastError;

  // A closed room never reconnects, so only this banner applies.
  if (state.roomClosed) {
    return (
      <div
        data-testid="room-closed-banner"
        className="flex items-center justify-center gap-3 border-b border-[var(--color-border-subtle)] px-6 py-2 text-center text-xs text-[var(--color-text-secondary)]"
        role="status"
      >
        <DoorClosed size={12} />
        {state.lastError ?? ROOM_CLOSED_FALLBACK}
        <Link to="/" className="ui-ghost-button text-xs">
          Back to home
        </Link>
      </div>
    );
  }

  return (
    <>
      {(!connected || state.isRejoining) && (
        <div
          data-testid="reconnecting-banner"
          className="flex items-center justify-center gap-2 border-b border-[var(--color-border-subtle)] px-6 py-2 text-center text-xs text-[var(--color-warning-text)]"
          role="status"
        >
          <WifiOff size={12} />
          Reconnecting to the room...
        </div>
      )}
      {bannerError && (
        <div
          data-testid="room-error-banner"
          className="flex items-center justify-center gap-2 border-b border-[var(--color-border-subtle)] px-6 py-2 text-center text-xs text-[var(--color-error-text)]"
          role="alert"
        >
          <AlertTriangle size={12} />
          {bannerError}
          {state.isReloadNeeded && (
            <button
              type="button"
              className="ui-ghost-button text-xs"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          )}
        </div>
      )}
      {connectedCount < 2 && (
        <div
          data-testid="waiting-banner"
          className="flex items-center justify-center gap-2 border-b border-[var(--color-border-subtle)] px-6 py-2 text-center text-xs text-[var(--color-text-tertiary)]"
        >
          <Clock size={12} />
          Waiting for partner...
        </div>
      )}
    </>
  );
}

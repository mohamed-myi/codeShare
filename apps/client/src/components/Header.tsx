import type { RoomMode, RoomUser, UserRole } from "@codeshare/shared";
import { useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { inviteUrlFor } from "../hooks/useCopyText.ts";
import { JoinRoomDialog } from "./JoinRoomDialog.js";
import { RoomCodeModal } from "./RoomCodeModal.js";

interface HeaderProps {
  roomCode: string;
  mode: RoomMode;
  users: RoomUser[];
  connected: boolean;
  /** A closed room never reconnects. */
  isRoomClosed?: boolean;
  currentUserId?: string | null;
}

export function Header({
  roomCode,
  mode,
  users,
  connected,
  isRoomClosed = false,
  currentUserId,
}: HeaderProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { roomCode: routeRoomCode } = useParams<{ roomCode: string }>();
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isJoinOpen, setIsJoinOpen] = useState(false);

  const isSolverActive = location.pathname.endsWith("/solve");
  const modeLabel = mode === "interview" ? "Interview" : "Collaboration";

  /** Opens the browser's share sheet when it has one; otherwise the copy dialog. */
  async function handleShare() {
    if (typeof navigator.share !== "function") {
      setIsShareOpen(true);
      return;
    }
    try {
      await navigator.share({ title: "Join my CodeShare room", url: inviteUrlFor(roomCode) });
    } catch (error) {
      // Cancelling the share sheet is not an error. Any other failure falls back to copy.
      if (error instanceof DOMException && error.name === "AbortError") return;
      setIsShareOpen(true);
    }
  }

  function handleNavigate() {
    const base = `/room/${routeRoomCode}/session`;
    navigate(isSolverActive ? base : `${base}/solve`);
  }

  return (
    <header
      className="flex h-14 shrink-0 items-center border-b border-[var(--color-border-subtle)] px-6 text-sm md:px-8"
      data-testid="room-header"
    >
      <div className="flex min-w-0 items-center gap-6">
        <span className="text-[var(--color-text-secondary)]">CodeShare</span>
        <span className="text-[var(--color-text-secondary)]">{modeLabel}</span>
        <button
          type="button"
          className="flex items-center gap-2 text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
          data-testid="room-code"
          aria-label={`Share room ${roomCode}`}
          onClick={handleShare}
        >
          <span>Share</span>
          <span className="font-[var(--font-family-mono)] text-xs tracking-[0.16em]">
            {roomCode}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setIsJoinOpen(true)}
          className="text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
          data-testid="join-room-button"
        >
          Join
        </button>
      </div>

      <div className="flex-1" />

      <div className="flex min-w-0 items-center gap-5 text-xs">
        {!connected && !isRoomClosed && (
          <span className="text-[var(--color-warning-text)]">Reconnecting...</span>
        )}
        {(connected || users.length >= 2) && (
          <div className="flex min-w-0 items-center gap-3 truncate text-[var(--color-text-tertiary)]">
            {users.map((user) => (
              <span key={user.id} className="flex items-center gap-1.5 truncate">
                <PresenceDot name={user.displayName} isConnected={user.connected} />
                {user.displayName}
                {!user.connected && <span>offline</span>}
                <RoleBadge mode={mode} role={user.role} isCurrentUser={user.id === currentUserId} />
              </span>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleNavigate}
        data-testid="toggle-problems-view"
        className="ml-6 text-sm text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
      >
        {isSolverActive ? "Problems" : "Back to Solver"}
      </button>

      <RoomCodeModal
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        roomCode={roomCode}
      />

      <JoinRoomDialog isOpen={isJoinOpen} onClose={() => setIsJoinOpen(false)} />
    </header>
  );
}

/** A filled dot for an online person, a hollow ring for an offline one. */
function PresenceDot({ name, isConnected }: { name: string; isConnected: boolean }) {
  const shape = isConnected
    ? "bg-[var(--color-success)]"
    : "border border-[var(--color-text-tertiary)] bg-transparent";
  return (
    <span
      role="img"
      aria-label={`${name} ${isConnected ? "online" : "offline"}`}
      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${shape}`}
    />
  );
}

function RoleBadge({
  mode,
  role,
  isCurrentUser,
}: {
  mode: RoomMode;
  role: UserRole;
  isCurrentUser: boolean;
}) {
  if (mode !== "interview") return null;

  const label = role === "interviewer" ? "Interviewer" : "Candidate";
  const suffix = isCurrentUser ? " (you)" : "";
  const colorClass =
    role === "interviewer"
      ? "text-[var(--color-accent-text)]"
      : "text-[var(--color-text-tertiary)]";

  return (
    <span className={`text-xs ${colorClass}`} data-testid={`role-badge-${role}`}>
      {label}
      {suffix}
    </span>
  );
}

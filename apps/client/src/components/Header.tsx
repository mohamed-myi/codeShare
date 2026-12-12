import type { RoomMode, RoomUser, UserRole } from "@codeshare/shared";
import { type MouseEvent, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { inviteUrlFor } from "../hooks/useCopyText.ts";
import { parseInterviewTimerState } from "../hooks/useInterviewTimer.ts";
import { useLeaveRoom } from "../hooks/useLeaveRoom.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { HeaderMenu, type HeaderMenuItem } from "./HeaderMenu.tsx";
import { HelpDialog } from "./HelpDialog.tsx";
import { InterviewTimer, type InterviewTimerProps } from "./InterviewTimer.tsx";
import { RoomCodeModal } from "./RoomCodeModal.js";

const PHONE_QUERY = "(max-width: 639px)";
const NAV_BUTTON_CLASS =
  "text-sm text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]";

interface HeaderProps {
  roomCode: string;
  mode: RoomMode;
  users: RoomUser[];
  connected: boolean;
  /** A closed room never reconnects. */
  isRoomClosed?: boolean;
  currentUserId?: string | null;
  /** Back to Solver only shows once a problem is picked. */
  isProblemPicked?: boolean;
  /** The interview timer from room state. Only interview rooms show it. */
  interviewTimer?: Omit<InterviewTimerProps, "canSetTarget" | "onSetTarget">;
  onSetInterviewTarget?: (minutes: number) => void;
  /**
   * Ends a running interview. Passed while the AI panel has no End of its own: the AI
   * interviewer is off, or its session has wrapped up.
   */
  onEndInterview?: () => void;
}

export function Header({
  roomCode,
  mode,
  users,
  connected,
  isRoomClosed = false,
  currentUserId,
  isProblemPicked = false,
  interviewTimer,
  onSetInterviewTarget,
  onEndInterview,
}: HeaderProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { roomCode: routeRoomCode } = useParams<{ roomCode: string }>();
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isLeaveOpen, setIsLeaveOpen] = useState(false);
  const [isEndOpen, setIsEndOpen] = useState(false);
  const [isTargetFormOpen, setIsTargetFormOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const leaveRoom = useLeaveRoom();
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const isSolverActive = location.pathname.endsWith("/solve");
  const modeLabel = mode === "interview" ? "Interview" : "Collaboration";
  const isInterviewer = users.some(
    (user) => user.id === currentUserId && user.role === "interviewer",
  );
  const timer = interviewTimer ? parseInterviewTimerState({ ...interviewTimer }) : null;
  const canEndInterview =
    mode === "interview" &&
    isInterviewer &&
    onEndInterview !== undefined &&
    timer !== null &&
    timer.interviewStartedAt !== null &&
    timer.interviewEndedAt === null;
  const canSetTarget = mode === "interview" && isInterviewer && onSetInterviewTarget !== undefined;
  // The phone header has no room for the Target button, so the menu opens the form.
  const isTargetInMenu =
    isPhone &&
    canSetTarget &&
    timer !== null &&
    !(timer.interviewStartedAt !== null && timer.interviewEndedAt !== null);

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

  /** The Home link asks first, like Leave room, so a click never drops the room by accident. */
  function handleHomeClick(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    setIsLeaveOpen(true);
  }

  // The Solver view always offers Problems; the Problems view offers the Solver only once picked.
  const viewToggleLabel = isSolverActive ? "Problems" : isProblemPicked ? "Back to Solver" : null;

  const menuItems: HeaderMenuItem[] = [
    ...(viewToggleLabel
      ? [{ label: viewToggleLabel, onSelect: handleNavigate, testId: "toggle-problems-view" }]
      : []),
    ...(isTargetInMenu
      ? [
          {
            label: timer?.interviewTargetMinutes != null ? "Change target" : "Add target",
            testId: "header-interview-target",
            onSelect: () => setIsTargetFormOpen(true),
          },
        ]
      : []),
    // Like the desktop button, which is disabled while disconnected: an End sent then would
    // wait in the socket buffer and end the interview on reconnect.
    ...(canEndInterview && connected
      ? [
          {
            label: "End interview",
            testId: "header-end-interview",
            onSelect: () => {
              menuButtonRef.current?.focus();
              setIsEndOpen(true);
            },
          },
        ]
      : []),
    {
      label: "Leave room",
      testId: "leave-room-button",
      onSelect: () => {
        // The menu item unmounts, so focus goes back to the menu button for the dialog to return to.
        menuButtonRef.current?.focus();
        setIsLeaveOpen(true);
      },
    },
    {
      label: "Help",
      testId: "help-button",
      onSelect: () => {
        menuButtonRef.current?.focus();
        setIsHelpOpen(true);
      },
    },
  ];

  return (
    <header
      className="flex h-14 shrink-0 items-center border-b border-[var(--color-border-subtle)] px-4 text-sm sm:px-6 md:px-8"
      data-testid="room-header"
    >
      <div className="flex min-w-0 items-center gap-4 sm:gap-6">
        <Link to="/" onClick={handleHomeClick} className={NAV_BUTTON_CLASS}>
          CodeShare
        </Link>
        {!isPhone && <span className="text-[var(--color-text-secondary)]">{modeLabel}</span>}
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
        {mode === "interview" && interviewTimer && (
          <InterviewTimer
            {...interviewTimer}
            canSetTarget={canSetTarget}
            onSetTarget={(minutes) => onSetInterviewTarget?.(minutes)}
            isTargetButtonHidden={isPhone}
            isTargetFormOpen={isPhone ? isTargetFormOpen : undefined}
            onTargetFormOpenChange={setIsTargetFormOpen}
            targetReturnFocusRef={menuButtonRef}
          />
        )}
        {canEndInterview && !isPhone && (
          <button
            type="button"
            onClick={() => setIsEndOpen(true)}
            disabled={!connected}
            data-testid="header-end-interview"
            className={`${NAV_BUTTON_CLASS} shrink-0 text-xs`}
          >
            End interview
          </button>
        )}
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

      {isPhone ? (
        <HeaderMenu ref={menuButtonRef} items={menuItems} className="ml-4" />
      ) : (
        <div className="ml-6 flex items-center gap-5">
          {viewToggleLabel && (
            <button
              type="button"
              onClick={handleNavigate}
              data-testid="toggle-problems-view"
              className={NAV_BUTTON_CLASS}
            >
              {viewToggleLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsHelpOpen(true)}
            data-testid="help-button"
            aria-label="Help"
            title="Help"
            className={`${NAV_BUTTON_CLASS} flex h-5 w-5 items-center justify-center rounded-full border border-[var(--color-border-strong)] text-xs`}
          >
            ?
          </button>
          <button
            type="button"
            onClick={() => setIsLeaveOpen(true)}
            data-testid="leave-room-button"
            className={NAV_BUTTON_CLASS}
          >
            Leave room
          </button>
        </div>
      )}

      <RoomCodeModal
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        roomCode={roomCode}
      />

      <HelpDialog isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />

      <ConfirmDialog
        isOpen={isEndOpen && canEndInterview}
        title="End the interview and create the scorecard?"
        message="The timer stops for both of you."
        confirmLabel="End interview"
        onConfirm={() => {
          setIsEndOpen(false);
          onEndInterview?.();
        }}
        onCancel={() => setIsEndOpen(false)}
      />

      <ConfirmDialog
        isOpen={isLeaveOpen}
        title="Leave this room?"
        message="You can come back with the invite link while the room is open."
        confirmLabel="Leave"
        onConfirm={() => {
          setIsLeaveOpen(false);
          leaveRoom();
        }}
        onCancel={() => setIsLeaveOpen(false)}
      />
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

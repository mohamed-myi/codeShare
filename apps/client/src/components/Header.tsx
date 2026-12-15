import type { RoomMode, RoomUser, UserRole } from "@codeshare/shared";
import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { inviteUrlFor } from "../hooks/useCopyText.ts";
import { parseInterviewTimerState } from "../hooks/useInterviewTimer.ts";
import { useLeaveRoom } from "../hooks/useLeaveRoom.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { useTheme } from "../hooks/useTheme.ts";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { HeaderMenu, type HeaderMenuItem } from "./HeaderMenu.tsx";
import { HelpDialog } from "./HelpDialog.tsx";
import { InterviewTimer, type InterviewTimerProps } from "./InterviewTimer.tsx";
import { PersonAvatar } from "./PersonAvatar.tsx";
import { RoomCodeModal } from "./RoomCodeModal.js";
import { ThemeToggle } from "./ThemeToggle.tsx";

/**
 * The full header needs more room in interview rooms (timer, target and End interview), so the
 * menu header starts below 840 px in Collaboration rooms and below 1280 px in interview rooms.
 */
const MENU_HEADER_QUERY: Record<RoomMode, string> = {
  collaboration: "(max-width: 839px)",
  interview: "(max-width: 1279px)",
};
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
  hintConsentSeconds?: number;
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
  hintConsentSeconds,
  interviewTimer,
  onSetInterviewTarget,
  onEndInterview,
}: HeaderProps) {
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { roomCode: routeRoomCode } = useParams<{ roomCode: string }>();
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isLeaveOpen, setIsLeaveOpen] = useState(false);
  const [isEndOpen, setIsEndOpen] = useState(false);
  const [isTargetFormOpen, setIsTargetFormOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const isMenuHeader = useMediaQuery(MENU_HEADER_QUERY[mode]);
  const leaveRoom = useLeaveRoom();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const endedLabelRef = useRef<HTMLSpanElement>(null);
  // The header's End button had focus last, so the end moves focus to "Ended" (AC-L53a).
  const isEndButtonFocused = useRef(false);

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
  const isInterviewEnded =
    timer !== null && timer.interviewStartedAt !== null && timer.interviewEndedAt !== null;

  // The End button unmounts when the end arrives, which leaves focus on the body.
  useLayoutEffect(() => {
    if (!isInterviewEnded || !isEndButtonFocused.current) return;
    isEndButtonFocused.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) endedLabelRef.current?.focus();
  }, [isInterviewEnded]);

  // The menu header has no room for the Target button, so the menu opens the form.
  const isTargetInMenu =
    isMenuHeader &&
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
    // A modified or non-primary click opens Home in a new tab or window, so the room stays.
    const isModified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (isModified || event.button !== 0) return;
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
            onSelect: () => setIsEndOpen(true),
          },
        ]
      : []),
    {
      label: "Leave room",
      testId: "leave-room-button",
      onSelect: () => setIsLeaveOpen(true),
    },
    {
      label: "Help",
      testId: "help-button",
      onSelect: () => setIsHelpOpen(true),
    },
    {
      label: "Dark mode",
      checked: theme === "dark",
      onSelect: toggleTheme,
      testId: "theme-menu-item",
    },
  ];

  return (
    <header
      className="flex h-14 shrink-0 items-center border-b border-[var(--color-border-section)] px-4 text-sm sm:px-6 md:px-8"
      data-testid="room-header"
    >
      {/* Only the people shrink, so a squeeze clips people and never covers a control. */}
      <div className="flex shrink-0 items-center gap-3 sm:gap-6">
        <Link to="/" onClick={handleHomeClick} className={`${NAV_BUTTON_CLASS} whitespace-nowrap`}>
          CodeShare
        </Link>
        {!isMenuHeader && (
          <span className="whitespace-nowrap text-[var(--color-text-secondary)]">{modeLabel}</span>
        )}
        <button
          type="button"
          className="flex items-center gap-2 whitespace-nowrap text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
          data-testid="room-code"
          aria-label={`Share room ${roomCode}`}
          onClick={handleShare}
        >
          <span>Share</span>
          {/* Interview rooms drop the code text below 640 px; the button keeps its name. */}
          <span
            className={`font-mono text-xs tracking-[0.16em]${mode === "interview" ? " max-sm:hidden" : ""}`}
          >
            {roomCode}
          </span>
        </button>
        {mode === "interview" && interviewTimer && (
          <InterviewTimer
            {...interviewTimer}
            canSetTarget={canSetTarget}
            onSetTarget={(minutes) => onSetInterviewTarget?.(minutes)}
            isTargetButtonHidden={isMenuHeader}
            isTargetFormOpen={isMenuHeader ? isTargetFormOpen : undefined}
            onTargetFormOpenChange={setIsTargetFormOpen}
            targetReturnFocusRef={menuButtonRef}
            endedLabelRef={endedLabelRef}
          />
        )}
        {canEndInterview && !isMenuHeader && (
          <button
            type="button"
            onClick={() => setIsEndOpen(true)}
            onFocus={() => {
              isEndButtonFocused.current = true;
            }}
            onBlur={(event) => {
              // A blur to nothing is the button going away or the confirm taking focus, which
              // returns it here when it closes.
              if (event.relatedTarget !== null) isEndButtonFocused.current = false;
            }}
            disabled={!connected}
            data-testid="header-end-interview"
            className={`${NAV_BUTTON_CLASS} shrink-0 whitespace-nowrap text-xs`}
          >
            End interview
          </button>
        )}
      </div>

      <div className="min-w-3 flex-1 sm:min-w-6" />

      <div className="flex min-w-0 items-center gap-3 text-xs sm:gap-5">
        {/* Below 640 px the "Reconnecting to the room..." banner says it. */}
        {!connected && !isRoomClosed && (
          <span className="shrink-0 whitespace-nowrap text-[var(--color-warning-text)] max-sm:hidden">
            Reconnecting...
          </span>
        )}
        {(connected || users.length >= 2) && (
          <div className="flex min-w-0 items-center gap-3 overflow-hidden text-[var(--color-text-tertiary)]">
            {users.map((user) =>
              isMenuHeader ? (
                <PersonAvatar
                  key={user.id}
                  name={user.displayName}
                  label={personLabel(mode, user, currentUserId)}
                  isConnected={user.connected}
                />
              ) : (
                <span key={user.id} className="flex min-w-0 items-center gap-1.5">
                  <PresenceDot name={user.displayName} isConnected={user.connected} />
                  <span className="min-w-0 truncate" title={user.displayName}>
                    {user.displayName}
                  </span>
                  {!user.connected && <span className="shrink-0 whitespace-nowrap">offline</span>}
                  <RoleBadge
                    mode={mode}
                    role={user.role}
                    isCurrentUser={user.id === currentUserId}
                  />
                </span>
              ),
            )}
          </div>
        )}
      </div>

      {isMenuHeader ? (
        <HeaderMenu
          ref={menuButtonRef}
          items={menuItems}
          label={modeLabel}
          people={<PeopleLines mode={mode} users={users} currentUserId={currentUserId} />}
          className="ml-3 shrink-0 sm:ml-4"
        />
      ) : (
        <div className="ml-6 flex shrink-0 items-center gap-5">
          {viewToggleLabel && (
            <button
              type="button"
              onClick={handleNavigate}
              data-testid="toggle-problems-view"
              className={`${NAV_BUTTON_CLASS} whitespace-nowrap`}
            >
              {viewToggleLabel}
            </button>
          )}
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setIsHelpOpen(true)}
            data-testid="help-button"
            aria-label="Help"
            title="Help"
            className={`${NAV_BUTTON_CLASS} ${ICON_BUTTON_CLASS} h-6 w-6 rounded-full border border-[var(--color-border-strong)] text-xs`}
          >
            ?
          </button>
          <button
            type="button"
            onClick={() => setIsLeaveOpen(true)}
            data-testid="leave-room-button"
            className={`${NAV_BUTTON_CLASS} whitespace-nowrap`}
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

      <HelpDialog
        hintConsentSeconds={hintConsentSeconds}
        isOpen={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
      />

      <ConfirmDialog
        isOpen={isEndOpen && canEndInterview}
        title="End the interview?"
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

/** The role badge text, shown only in interview rooms. */
function roleText(mode: RoomMode, role: UserRole, isCurrentUser: boolean): string | null {
  if (mode !== "interview") return null;
  const label = role === "interviewer" ? "Interviewer" : "Candidate";
  return isCurrentUser ? `${label} (you)` : label;
}

/** "<name>, <role>, <state>" for an avatar (AC-H3c). */
function personLabel(mode: RoomMode, user: RoomUser, currentUserId?: string | null): string {
  const role = roleText(mode, user.role, user.id === currentUserId);
  return [user.displayName, role, user.connected ? "online" : "offline"]
    .filter((part) => part !== null)
    .join(", ");
}

/** The people in the open room menu, 1 line each, outside the menu items (AC-H3d). */
function PeopleLines({
  mode,
  users,
  currentUserId,
}: {
  mode: RoomMode;
  users: RoomUser[];
  currentUserId?: string | null;
}) {
  if (users.length === 0) return null;
  return (
    <ul
      aria-label="People in the room"
      className="flex shrink-0 flex-col border-b border-[var(--color-border-subtle)] pb-1 text-xs text-[var(--color-text-tertiary)]"
    >
      {users.map((user) => (
        <li key={user.id} className="flex min-w-0 items-center gap-1.5 px-3 py-1">
          <span
            className="min-w-0 truncate text-[var(--color-text-secondary)]"
            title={user.displayName}
          >
            {user.displayName}
          </span>
          <RoleBadge mode={mode} role={user.role} isCurrentUser={user.id === currentUserId} />
          {!user.connected && <span className="shrink-0 whitespace-nowrap">offline</span>}
        </li>
      ))}
    </ul>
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
  const text = roleText(mode, role, isCurrentUser);
  if (text === null) return null;

  const colorClass =
    role === "interviewer"
      ? "text-[var(--color-accent-text)]"
      : "text-[var(--color-text-tertiary)]";

  return (
    <span
      className={`shrink-0 whitespace-nowrap text-xs ${colorClass}`}
      data-testid={`role-badge-${role}`}
    >
      {text}
    </span>
  );
}

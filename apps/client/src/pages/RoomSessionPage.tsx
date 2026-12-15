import { SocketEvents } from "@codeshare/shared";
import { Check, Clock, DoorClosed, Link2, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { CopiedAnnouncement } from "../components/CopiedAnnouncement.tsx";
import { Header } from "../components/Header.tsx";
import { JoinFailurePage } from "../components/JoinFailurePage.tsx";
import { RoomErrorBoundary } from "../components/RoomErrorBoundary.tsx";
import { inviteUrlFor, useCopyText } from "../hooks/useCopyText.ts";
import { focusPageStart } from "../hooks/useFocusReset.ts";
import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { useTargetReachedNotice } from "../hooks/useTargetReachedNotice.ts";
import { Notice, NoticeProvider } from "../providers/NoticeProvider.tsx";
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
      <NoticeProvider key={`notices-${roomCode}`}>
        <SocketProvider key={`socket-${roomCode}`}>
          <RoomProvider>
            <YjsProvider key={`yjs-${roomCode}`}>
              <RoomSessionLayout />
            </YjsProvider>
          </RoomProvider>
        </SocketProvider>
      </NoticeProvider>
    </RoomErrorBoundary>
  );
}

/** Moves this person to the Solver on each real pick or switch. A join or reload never moves. */
function useMoveToSolverOnPick(pickCount: number) {
  const { roomCode } = useParams<{ roomCode: string }>();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const handledCount = useRef(pickCount);

  useEffect(() => {
    if (pickCount === handledCount.current) return;
    handledCount.current = pickCount;
    const solverPath = `/room/${roomCode}/session/solve`;
    if (pathname !== solverPath) navigate(solverPath);
  }, [pickCount, pathname, roomCode, navigate]);
}

function RoomSessionLayout() {
  const { state, retryJoin } = useRoom();
  const { roomCode } = useParams();
  const { socket, connected, connectionRefusal } = useSocket();
  const [afterRetry, setAfterRetry] = useState(false);
  const failure =
    connectionRefusal?.code === "rate_limited"
      ? { kind: "rate_limited" as const, retryAfterSeconds: connectionRefusal.retryAfterSeconds }
      : connectionRefusal?.code === "unavailable"
        ? { kind: "unavailable" as const }
        : state.joinFailure;
  useEffect(() => {
    if (!afterRetry || failure) return;
    focusPageStart();
    if (!state.isRejoining && connected) setAfterRetry(false);
  }, [afterRetry, failure, state.isRejoining, connected]);
  const setInterviewTarget = useCallback(
    (minutes: number) => socket?.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes }),
    [socket],
  );
  const { endInterview, endError, dismissEndError } = useHeaderEndInterview();
  useMoveToSolverOnPick(state.problemPickCount);
  if (failure)
    return (
      <JoinFailurePage
        failure={failure}
        afterRetry={afterRetry}
        retry={() => {
          setAfterRetry(true);
          retryJoin();
        }}
      />
    );
  // The AI panel hides its End once the AI session wraps, so the header offers it then too.
  // While the next AI session starts after a switch, room state already counts it as open, so
  // the header offers no End until the new session takes over (AC-XF1b).
  const isNextSessionStarting =
    state.interviewerEnabled && state.interviewerPhase === "wrapped" && state.isAiSessionOpenInSync;
  const isHeaderEndShown =
    !state.interviewerEnabled || (state.interviewerPhase === "wrapped" && !isNextSessionStarting);

  return (
    <div className="app-screen flex h-screen flex-col bg-[var(--color-bg-primary)]">
      <Header
        roomCode={state.roomCode || roomCode?.toLowerCase() || ""}
        mode={state.mode}
        users={state.users}
        connected={connected}
        isRoomClosed={state.roomClosed}
        currentUserId={state.currentUserId}
        isProblemPicked={state.problemId !== null}
        hintConsentSeconds={state.hintConsentSeconds}
        interviewTimer={{
          interviewStartedAt: state.interviewStartedAt,
          interviewEndedAt: state.interviewEndedAt,
          interviewElapsedMs: state.interviewElapsedMs,
          interviewTargetMinutes: state.interviewTargetMinutes,
        }}
        onSetInterviewTarget={setInterviewTarget}
        onEndInterview={isHeaderEndShown ? endInterview : undefined}
      />
      {state.mode === "interview" && <TargetReachedNotice />}
      <InterviewerAnnouncer />
      <main className="flex min-h-0 flex-1 flex-col">
        <RoomBanners />
        {endError && (
          <Notice
            kind="error"
            testId="header-end-error"
            text={endError}
            onDismiss={dismissEndError}
          />
        )}
        <Outlet />
      </main>
    </div>
  );
}

function InterviewerAnnouncer() {
  const { state, dispatch } = useRoom();
  const batch = state.announcedChat;
  useEffect(() => {
    const last = batch?.messages.at(-1);
    if (last && batch?.pending) dispatch({ type: "INTERVIEWER_ANNOUNCED", lastId: last.id });
  }, [batch, dispatch]);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-relevant="additions"
      className="sr-only"
    >
      {batch?.messages.map((message) => (
        <div key={message.id}>
          {message.authorName}: {message.text}
        </div>
      ))}
    </div>
  );
}

/** Renders nothing. Its own component, so the timer's tick never re-renders the room shell. */
function TargetReachedNotice() {
  const { state } = useRoom();
  useTargetReachedNotice({
    interviewStartedAt: state.interviewStartedAt,
    interviewEndedAt: state.interviewEndedAt,
    interviewElapsedMs: state.interviewElapsedMs,
    interviewTargetMinutes: state.interviewTargetMinutes,
  });
  return null;
}

/**
 * End interview from the header. The server answers a refused End with INTERVIEWER_ERROR, which
 * otherwise only shows in the AI tab, so an error that follows a header End shows as a notice.
 */
function useHeaderEndInterview() {
  const { state, dispatch } = useRoom();
  const { socket } = useSocket();
  const [endError, setEndError] = useState<string | null>(null);
  const isPending = useRef(false);

  const endInterview = useCallback(() => {
    isPending.current = true;
    setEndError(null);
    // Clear the last error first, so a refusal with the same text still changes state.
    dispatch({ type: "INTERVIEWER_ERROR_CLEARED" });
    socket?.emit(SocketEvents.INTERVIEWER_END);
  }, [socket, dispatch]);

  useEffect(() => {
    if (!isPending.current || !state.interviewerError) return;
    isPending.current = false;
    setEndError(state.interviewerError);
  }, [state.interviewerError]);

  useEffect(() => {
    if (!state.interviewEndedAt) return;
    isPending.current = false;
    setEndError(null);
  }, [state.interviewEndedAt]);

  const dismissEndError = useCallback(() => setEndError(null), []);
  return { endInterview, endError, dismissEndError };
}

const ROOM_CLOSED_FALLBACK = "This room has closed.";

function RoomBanners() {
  const { state, dispatch } = useRoom();
  const { roomCode } = useParams<{ roomCode: string }>();
  const { connected, connectionError } = useSocket();
  const bannerError = connectionError ?? state.lastError;
  const navigate = useNavigate();
  const notice = state.hintRequestNotice;

  // A closed room never reconnects, so only this banner applies.
  if (state.roomClosed) {
    return (
      <div
        data-testid="room-closed-banner"
        className="flex items-center justify-center gap-3 border-b border-[var(--color-border-section)] px-6 py-2 text-center text-xs text-[var(--color-text-secondary)]"
        role="status"
      >
        <DoorClosed size={12} />
        {state.lastError ?? ROOM_CLOSED_FALLBACK}
        <Link to="/" className="ui-ghost-button text-xs">
          Go to Home
        </Link>
      </div>
    );
  }

  return (
    <>
      {(!connected || state.isRejoining) && (
        <div
          data-testid="reconnecting-banner"
          className="flex items-center justify-center gap-2 border-b border-[var(--color-border-section)] px-6 py-2 text-center text-xs text-[var(--color-warning-text)]"
          role="status"
        >
          <WifiOff size={12} />
          Reconnecting to the room...
        </div>
      )}
      {notice && notice.requestId === state.pendingHintRequest?.requestId && (
        <Notice
          key={notice.requestId}
          kind="info"
          text={`${notice.name} requested a hint`}
          action={{
            label: "Review",
            onClick: () => {
              dispatch({ type: "REVIEW_HINT", requestId: notice.requestId });
              navigate(`/room/${roomCode}/session/solve`, { replace: true });
            },
          }}
        />
      )}
      {bannerError && (
        <Notice
          kind="error"
          testId="room-error-notice"
          text={bannerError}
          // Only the room's own error can be dismissed; the socket owns connectionError.
          onDismiss={connectionError ? undefined : () => dispatch({ type: "ERROR_DISMISSED" })}
          action={
            state.isReloadNeeded
              ? { label: "Reload", onClick: () => window.location.reload() }
              : undefined
          }
        />
      )}
      {/* A partner who is seated but offline (a reload or a short drop) still counts (AC-L27). */}
      {state.users.length < 2 && (
        <WaitingBanner roomCode={roomCode?.toLowerCase() ?? state.roomCode} />
      )}
    </>
  );
}

/** Shown while the host waits alone, with a quick way to send the invite link. */
function WaitingBanner({ roomCode }: { roomCode: string }) {
  const { copiedField, copyCount, copy } = useCopyText<"invite">(roomCode);
  const isCopied = copiedField === "invite";

  return (
    <div
      data-testid="waiting-banner"
      className="flex items-center justify-center gap-2 border-b border-[var(--color-border-section)] px-6 py-2 text-center text-xs text-[var(--color-text-tertiary)]"
    >
      <Clock size={12} aria-hidden="true" />
      Waiting for partner...
      <button
        type="button"
        onClick={() => copy(inviteUrlFor(roomCode), "invite")}
        className="ui-ghost-button flex items-center gap-1 text-xs"
        data-testid="copy-invite-button"
      >
        {isCopied ? <Check size={12} aria-hidden="true" /> : <Link2 size={12} aria-hidden="true" />}
        {isCopied ? "Copied" : "Copy invite link"}
      </button>
      <CopiedAnnouncement isCopied={isCopied} copyCount={copyCount} />
    </div>
  );
}

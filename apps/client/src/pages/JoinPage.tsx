import {
  CLIENT_LOG_EVENTS,
  displayNameSchema,
  type RoomInfoResponse,
  roomInfoResponseSchema,
} from "@codeshare/shared";
import { Loader2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { focusPageStart } from "../hooks/useFocusReset.ts";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { AccessRequiredError, RateLimitedError } from "../lib/accessEvents.ts";
import { checkRoom } from "../lib/api.js";
import {
  EMPTY_DISPLAY_NAME_ERROR,
  FIELD_ERROR_CLASS,
  FIELD_LABEL_CLASS,
} from "../lib/formStyles.ts";
import { getBrowserLogger } from "../lib/logger.ts";

// The host name is checked on its own so a bad or blank host name falls back to
// the generic invite line instead of failing the whole room check.
const roomInfoWithoutHostSchema = roomInfoResponseSchema.omit({ hostDisplayName: true });

type CheckedRoomInfo = Omit<RoomInfoResponse, "hostDisplayName"> & { hostName: string | null };

function parseRoomInfo(raw: unknown): CheckedRoomInfo | null {
  const parsed = roomInfoWithoutHostSchema.safeParse(raw);
  if (!parsed.success) return null;
  const rawHost =
    typeof raw === "object" && raw !== null && "hostDisplayName" in raw
      ? raw.hostDisplayName
      : undefined;
  const host = displayNameSchema.safeParse(rawHost);
  return { ...parsed.data, hostName: host.success ? host.data : null };
}

export function JoinPage() {
  const { roomCode } = useParams<{ roomCode: string }>();
  usePageTitle(`Join room ${roomCode ?? ""}`);
  const navigate = useNavigate();
  const logger = getBrowserLogger(window.location.pathname);
  const [displayName, setDisplayName] = useState("");
  const [roomInfo, setRoomInfo] = useState<CheckedRoomInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [waitText, setWaitText] = useState<string | null>(null);
  useEffect(() => {
    if (!loading && checkAttempt > 0) focusPageStart();
  }, [checkAttempt, loading]);
  const [nameError, setNameError] = useState<string | null>(null);
  // Keys the alert, so a repeated failed submit mounts a new one that is announced again.
  const [failedSubmits, setFailedSubmits] = useState(0);
  const fieldId = useId();
  const nameInputId = `${fieldId}-name`;
  const nameErrorId = `${fieldId}-name-error`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: checkAttempt re-runs the room check when the user presses Retry.
  useEffect(() => {
    if (!roomCode) return;

    const abortController = new AbortController();
    setLoading(true);
    setConnectionFailed(false);
    setWaitText(null);
    setRoomInfo(null);

    checkRoom(roomCode, abortController.signal)
      .then((rawRoomInfo: unknown) => {
        const nextRoomInfo = parseRoomInfo(rawRoomInfo);
        if (!nextRoomInfo) {
          // A malformed body is a server problem, not "room not found" (AC-F17).
          setConnectionFailed(true);
          return;
        }
        setRoomInfo(nextRoomInfo);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (err instanceof AccessRequiredError || abortController.signal.aborted) return;
        if (err instanceof RateLimitedError) setWaitText(err.message);
        // Network failures and error statuses mean the server couldn't answer,
        // which is not the same as the server saying the room doesn't exist.
        setConnectionFailed(true);
      })
      .finally(() => {
        if (!abortController.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      abortController.abort();
    };
  }, [roomCode, checkAttempt]);

  function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError(EMPTY_DISPLAY_NAME_ERROR);
      setFailedSubmits((count) => count + 1);
      return;
    }
    if (!roomCode) return;
    try {
      sessionStorage.setItem("displayName", trimmed);
      navigate(`/room/${roomCode}/session`);
    } catch (error) {
      void logger.error({
        event: CLIENT_LOG_EVENTS.CLIENT_SESSION_PERSIST_FAILED,
        error: error instanceof Error ? error : new Error("Failed to store display name."),
        context: {
          storage_key: "displayName",
        },
      });
    }
  }

  if (loading) {
    return (
      <main className="app-screen flex min-h-screen items-center justify-center px-6">
        <div className="flex items-center gap-2 text-[var(--color-text-tertiary)]">
          <Loader2 size={16} className="animate-spin" />
          Checking room...
        </div>
      </main>
    );
  }

  if (connectionFailed) {
    return (
      <main className="app-screen flex min-h-screen items-center px-6 py-8 md:px-10">
        <div
          role="alert"
          className="mx-auto w-full max-w-3xl border-t border-[var(--color-border-section)] pt-8"
        >
          <h1 className="mt-4 text-4xl font-medium tracking-[-0.04em] text-[var(--color-text-primary)]">
            {waitText ? "Couldn't check the room" : "Couldn't reach CodeShare"}
          </h1>
          <p className="mt-4 max-w-xl text-base leading-7 text-[var(--color-text-secondary)]">
            {waitText ?? "Check your connection and try again."}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="ui-flat-button text-sm"
              onClick={() => setCheckAttempt((attempt) => attempt + 1)}
            >
              Retry
            </button>
            <Link to="/" className="ui-ghost-button text-sm">
              Go to Home
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!roomInfo?.exists) {
    return (
      <main className="app-screen flex min-h-screen items-center px-6 py-8 md:px-10">
        <div className="mx-auto w-full max-w-3xl border-t border-[var(--color-border-section)] pt-8">
          <h1 className="mt-4 text-4xl font-medium tracking-[-0.04em] text-[var(--color-text-primary)]">
            Room not found
          </h1>
          <p className="mt-4 max-w-xl text-base leading-7 text-[var(--color-text-secondary)]">
            It may have expired or the link is invalid.
          </p>
          <Link to="/" className="ui-ghost-button mt-6 text-sm">
            Go to Home
          </Link>
        </div>
      </main>
    );
  }

  if (
    roomInfo.userCount !== undefined &&
    roomInfo.maxUsers !== undefined &&
    roomInfo.userCount >= roomInfo.maxUsers
  ) {
    return (
      <main className="app-screen flex min-h-screen items-center px-6 py-8 md:px-10">
        <div className="mx-auto w-full max-w-3xl border-t border-[var(--color-border-section)] pt-8">
          <h1 className="mt-4 text-4xl font-medium tracking-[-0.04em] text-[var(--color-text-primary)]">
            This room is full
          </h1>
          <p className="mt-4 text-base leading-7 text-[var(--color-text-secondary)]">
            Ask your partner for a new invite, or create a room.
          </p>
          <Link to="/" className="ui-ghost-button mt-6 text-sm">
            Go to Home
          </Link>
        </div>
      </main>
    );
  }

  const modeLabel = roomInfo.mode === "interview" ? "Interview" : "Collaboration";
  const roleHint = roomInfo.mode === "interview" ? "You'll join as Candidate" : null;
  const { hostName } = roomInfo;
  // Rendered as a text node only (R-11): never as HTML.
  const inviteLine = hostName
    ? `${hostName} invited you to pair on a problem.`
    : "You're invited to pair on a problem.";

  return (
    <main className="app-screen flex min-h-screen items-center px-6 py-8 md:px-10">
      <div className="mx-auto grid w-full max-w-5xl gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)] lg:gap-16">
        <section className="flex flex-col justify-center gap-4">
          <h1 className="text-5xl leading-[0.96] font-medium tracking-[-0.04em] text-[var(--color-text-primary)] sm:text-6xl">
            Join room
          </h1>
          <p className="max-w-xl text-lg leading-7 text-[var(--color-text-primary)]">
            {inviteLine}
          </p>
          <p className="max-w-xl text-base leading-7 text-[var(--color-text-secondary)]">
            {modeLabel} room &mdash; {roomInfo.userCount}/{roomInfo.maxUsers} users
          </p>
          {roleHint && <p className="text-sm text-[var(--color-text-tertiary)]">{roleHint}</p>}
        </section>

        <section className="border-t border-[var(--color-border-section)] pt-6 lg:border-t-0 lg:border-l lg:pl-10 lg:pt-0">
          <form noValidate onSubmit={handleJoin} aria-label="Join room">
            <label htmlFor={nameInputId} className={FIELD_LABEL_CLASS}>
              Display name
            </label>
            <input
              id={nameInputId}
              type="text"
              placeholder="Your display name"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                setNameError(null);
              }}
              maxLength={30}
              autoComplete="nickname"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
              className="ui-line-control text-base"
            />
            {nameError && (
              <p key={failedSubmits} id={nameErrorId} role="alert" className={FIELD_ERROR_CLASS}>
                {nameError}
              </p>
            )}
            <button
              type="submit"
              data-testid="join-room-button"
              className="ui-flat-button mt-8 w-full justify-center"
            >
              Join
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

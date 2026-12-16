import type { RoomMode } from "@codeshare/shared";
import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { Loader2 } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Select } from "../components/Select.tsx";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { AccessRequiredError, RateLimitedError } from "../lib/accessEvents.ts";
import { checkRoom, createRoom } from "../lib/api.js";
import {
  EMPTY_DISPLAY_NAME_ERROR,
  FIELD_ERROR_CLASS,
  FIELD_LABEL_CLASS,
} from "../lib/formStyles.ts";
import { getBrowserLogger } from "../lib/logger.ts";
import { extractRoomCode, formatRoomCode, normalizeRoomCodeInput } from "../lib/roomCodeUtils.js";

type Tab = "create" | "join";

const TABS: readonly Tab[] = ["create", "join"];

const MODE_OPTIONS = [
  {
    value: "collaboration",
    label: "Collaboration",
    description: "Solve together, with hints when you're stuck.",
  },
  {
    value: "interview",
    label: "Interview",
    description: "One person interviews, the other solves.",
  },
];

const FOOTER_LINKS = [
  { to: "/status", label: "Status" },
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
] as const;

export function HomePage() {
  usePageTitle();
  const navigate = useNavigate();
  const logger = getBrowserLogger(window.location.pathname);
  const [displayName, setDisplayName] = useState("");
  const [mode, setMode] = useState<RoomMode>("collaboration");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("create");
  const inactiveTab = activeTab === "create" ? "join" : "create";
  const [roomCodeInput, setRoomCodeInput] = useState("");
  // Keys each alert, so a repeated failed submit mounts a new one that is announced again.
  const [submitCount, setSubmitCount] = useState(0);
  const fieldId = useId();
  const nameInputId = `${fieldId}-name`;
  const nameErrorId = `${fieldId}-name-error`;
  const codeInputId = `${fieldId}-code`;
  const codeErrorId = `${fieldId}-code-error`;
  const tabId = (tab: Tab) => `${fieldId}-tab-${tab}`;
  const panelId = (tab: Tab) => `${fieldId}-panel-${tab}`;
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ create: null, join: null });

  function clearErrors() {
    setError(null);
    setNameError(null);
    setCodeError(null);
  }

  function handleTabSwitch(tab: Tab) {
    setActiveTab(tab);
    clearErrors();
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const current = TABS.indexOf(activeTab);
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % TABS.length;
        break;
      case "ArrowLeft":
        next = (current - 1 + TABS.length) % TABS.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = TABS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const tab = TABS[next] ?? "create";
    if (tab !== activeTab) handleTabSwitch(tab);
    tabRefs.current[tab]?.focus();
  }

  function handleRoomCodeChange(raw: string) {
    const stripped = extractRoomCode(raw);
    setRoomCodeInput(formatRoomCode(stripped));
    setCodeError(null);
    setError(null);
  }

  function handleDisplayNameChange(value: string) {
    setDisplayName(value);
    setNameError(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setSubmitCount((count) => count + 1);
    if (activeTab === "create") {
      void handleCreate();
    } else {
      void handleJoin();
    }
  }

  async function handleCreate() {
    clearErrors();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError(EMPTY_DISPLAY_NAME_ERROR);
      return;
    }

    setLoading(true);

    try {
      const { roomCode } = await createRoom(mode, trimmed);
      try {
        sessionStorage.setItem("displayName", trimmed);
      } catch (error) {
        await logger.error({
          event: CLIENT_LOG_EVENTS.CLIENT_SESSION_PERSIST_FAILED,
          error: error instanceof Error ? error : new Error("Failed to store display name."),
          context: {
            storage_key: "displayName",
          },
        });
        throw error;
      }
      navigate(`/room/${roomCode}/session`);
    } catch (err) {
      if (!(err instanceof AccessRequiredError))
        setError(
          err instanceof RateLimitedError
            ? err.message
            : "Failed to create room. Please try again.",
        );
      setLoading(false);
    }
  }

  async function handleJoin() {
    clearErrors();
    const trimmed = displayName.trim();
    const normalized = normalizeRoomCodeInput(roomCodeInput);
    if (!normalized) {
      setCodeError("Enter the room code, like abc-xyz.");
    }
    if (!trimmed) {
      setNameError(EMPTY_DISPLAY_NAME_ERROR);
    }
    if (!normalized || !trimmed) return;

    setLoading(true);

    try {
      const info = await checkRoom(normalized);
      if (!info.exists) {
        setCodeError("Room not found. Check the code and try again.");
        setLoading(false);
        return;
      }
      if (
        info.userCount !== undefined &&
        info.maxUsers !== undefined &&
        info.userCount >= info.maxUsers
      ) {
        setCodeError("This room is full. Ask your partner for a new invite, or create a room.");
        setLoading(false);
        return;
      }
      try {
        sessionStorage.setItem("displayName", trimmed);
      } catch (error) {
        await logger.error({
          event: CLIENT_LOG_EVENTS.CLIENT_SESSION_PERSIST_FAILED,
          error: error instanceof Error ? error : new Error("Failed to store display name."),
          context: {
            storage_key: "displayName",
          },
        });
        throw error;
      }
      navigate(`/room/${normalized}/session`);
    } catch (err) {
      if (!(err instanceof AccessRequiredError))
        setError(
          err instanceof RateLimitedError ? err.message : "Failed to join room. Please try again.",
        );
      setLoading(false);
    }
  }

  return (
    <main
      className="app-screen flex min-h-screen flex-col px-6 py-8 md:px-10 md:py-10"
      data-testid="home-page"
    >
      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-7xl flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center border-b border-[var(--color-border-section)] text-sm text-[var(--color-text-secondary)]">
          <span className="font-medium tracking-[-0.02em] text-[var(--color-text-primary)]">
            CodeShare
          </span>
          <ThemeToggle className="ml-auto" />
        </div>
        <div className="grid flex-1 items-start gap-16 pt-10 sm:pt-24 lg:grid-cols-[minmax(0,1fr)_400px] lg:pt-20">
          <section className="max-w-3xl" data-testid="home-hero">
            <h1 className="text-5xl leading-[0.96] font-medium tracking-[-0.04em] text-[var(--color-text-primary)] sm:text-6xl">
              CodeShare
            </h1>
            <p className="mt-5 text-sm text-[var(--color-text-tertiary)]">
              Python, 150 NeetCode problems, AI interviewer
            </p>
          </section>

          <section className="fade-up-in" data-testid="home-actions">
            <div className="flex" role="tablist">
              <button
                type="button"
                role="tab"
                id={tabId("create")}
                ref={(el) => {
                  tabRefs.current.create = el;
                }}
                aria-selected={activeTab === "create"}
                aria-controls={panelId("create")}
                tabIndex={activeTab === "create" ? 0 : -1}
                data-testid="tab-create"
                onClick={() => handleTabSwitch("create")}
                onKeyDown={handleTabKeyDown}
                className={`flex-1 border-b pb-3 text-left text-sm transition-all duration-[140ms] ease-in-out ${
                  activeTab === "create"
                    ? "border-[var(--color-accent)]/80 text-[var(--color-text-primary)]"
                    : "border-[var(--color-accent)]/10 text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
                }`}
              >
                Create room
              </button>
              <button
                type="button"
                role="tab"
                id={tabId("join")}
                ref={(el) => {
                  tabRefs.current.join = el;
                }}
                aria-selected={activeTab === "join"}
                aria-controls={panelId("join")}
                tabIndex={activeTab === "join" ? 0 : -1}
                data-testid="tab-join"
                onClick={() => handleTabSwitch("join")}
                onKeyDown={handleTabKeyDown}
                className={`flex-1 border-b pb-3 text-left text-sm transition-all duration-[140ms] ease-in-out ${
                  activeTab === "join"
                    ? "border-[var(--color-accent)]/80 text-[var(--color-text-primary)]"
                    : "border-[var(--color-accent)]/10 text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
                }`}
              >
                Join room
              </button>
            </div>

            <div
              role="tabpanel"
              hidden
              id={panelId(inactiveTab)}
              aria-labelledby={tabId(inactiveTab)}
            />
            <div role="tabpanel" id={panelId(activeTab)} aria-labelledby={tabId(activeTab)}>
              <form
                className="mt-10 space-y-6"
                noValidate
                onSubmit={handleSubmit}
                aria-label={activeTab === "create" ? "Create room" : "Join room"}
              >
                {activeTab === "join" && (
                  <div>
                    <label htmlFor={codeInputId} className={FIELD_LABEL_CLASS}>
                      Room code
                    </label>
                    <input
                      id={codeInputId}
                      type="text"
                      placeholder="abc-xyz"
                      value={roomCodeInput}
                      onChange={(e) => handleRoomCodeChange(e.target.value)}
                      autoComplete="off"
                      aria-invalid={codeError ? true : undefined}
                      aria-describedby={codeError ? codeErrorId : undefined}
                      data-testid="room-code-input"
                      className="ui-line-control font-mono text-base tracking-[0.22em]"
                    />
                    {codeError && (
                      <p
                        key={submitCount}
                        id={codeErrorId}
                        role="alert"
                        className={FIELD_ERROR_CLASS}
                      >
                        {codeError}
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label htmlFor={nameInputId} className={FIELD_LABEL_CLASS}>
                    Display name
                  </label>
                  <input
                    id={nameInputId}
                    type="text"
                    placeholder="Your display name"
                    value={displayName}
                    onChange={(e) => handleDisplayNameChange(e.target.value)}
                    maxLength={30}
                    autoComplete="nickname"
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={nameError ? nameErrorId : undefined}
                    className="ui-line-control text-base"
                  />
                  {nameError && (
                    <p
                      key={submitCount}
                      id={nameErrorId}
                      role="alert"
                      className={FIELD_ERROR_CLASS}
                    >
                      {nameError}
                    </p>
                  )}
                </div>

                {activeTab === "create" && (
                  <div>
                    <span className={FIELD_LABEL_CLASS}>Room mode</span>
                    <Select
                      ariaLabel="Room mode"
                      value={mode}
                      onChange={(v) => setMode(v as RoomMode)}
                      options={MODE_OPTIONS}
                    />
                  </div>
                )}

                {activeTab === "create" ? (
                  <button
                    type="submit"
                    data-testid="create-room-button"
                    disabled={loading}
                    className="ui-flat-button w-full justify-center"
                  >
                    {loading && <Loader2 size={16} className="animate-spin" />}
                    {loading ? "Creating..." : "Create room"}
                  </button>
                ) : (
                  <button
                    type="submit"
                    data-testid="join-room-button"
                    disabled={loading}
                    className="ui-flat-button w-full justify-center"
                  >
                    {loading && <Loader2 size={16} className="animate-spin" />}
                    {loading ? "Joining..." : "Join room"}
                  </button>
                )}

                {error && (
                  <p
                    key={submitCount}
                    role="alert"
                    className="text-sm text-[var(--color-error-text)]"
                  >
                    {error}
                  </p>
                )}
              </form>
            </div>
          </section>
        </div>
        <footer className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2">
          {FOOTER_LINKS.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="text-xs text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-secondary)]"
            >
              {link.label}
            </Link>
          ))}
        </footer>
      </div>
    </main>
  );
}

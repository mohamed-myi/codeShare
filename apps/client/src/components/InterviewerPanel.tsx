import type { InterviewerMessage } from "@codeshare/shared";
import { Bot, CircleStop, ClipboardList, Loader2, Power, Send } from "lucide-react";
import {
  type FocusEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { requestLineHighlight } from "../lib/editorHighlight.ts";
import { selectVisibleTranscript } from "../reducers/roomReducer.ts";

interface InterviewerPanelProps {
  enabled: boolean;
  focusAfterToggle?: boolean;
  phase: "awaiting_approach" | "coding" | "wrapped";
  /** The full transcript. Only the current problem's messages show. */
  transcript: InterviewerMessage[];
  /** The current problem; null shows every message. */
  problemId?: string | null;
  /** Who is looking: the empty state speaks to that role, and the interviewer can't chat. */
  viewerRole?: "interviewer" | "candidate" | "peer";
  error: string | null;
  scorecardPending: boolean;
  /** A scorecard arrived on this page, so it can be opened again after its dialog closes. */
  hasScorecard?: boolean;
  onViewScorecard?: () => void;
  viewScorecardRef?: RefObject<HTMLButtonElement | null>;
  connected: boolean;
  canToggle: boolean;
  /** The interview room's timer stopped: the AI can't start again (AC-M17c, AC-XF2). */
  isInterviewEnded?: boolean;
  /** Opens the Start confirm, which the page owns (AC-M20c). */
  onRequestStart?: () => void;
  /** Opens the Turn off confirm, which the page owns (AC-M20b). */
  onRequestTurnOff?: () => void;
  onSendMessage: (text: string) => void;
  /** Opens the End interview confirm, which the page owns so a remount can't drop it. */
  onRequestEnd: () => void;
  onSeen: () => void;
  /** The chat draft. The page owns it so it survives a remount; omitted, the panel keeps its own. */
  draft?: string;
  onDraftChange?: (draft: string) => void;
}

const PHASE_LABELS = {
  awaiting_approach: "Discussing approach",
  coding: "Coding",
  wrapped: "Interview complete",
} as const;

function MessageBubble({ message }: { message: InterviewerMessage }) {
  const isInterviewer = message.role === "interviewer";
  return (
    <div className={`flex ${isInterviewer ? "justify-start" : "justify-end"}`}>
      <div
        className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
          isInterviewer
            ? "bg-[var(--color-bg-elevated)] text-[var(--color-text-primary)]"
            : "bg-[var(--color-info-subtle)] text-[var(--color-text-primary)]"
        }`}
      >
        <span className="mb-0.5 flex items-center gap-1 text-[10px] text-[var(--color-text-tertiary)]">
          {isInterviewer ? <Bot size={11} aria-hidden="true" /> : null}
          {message.authorName}
        </span>
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
        {message.lineRef ? (
          <button
            type="button"
            data-testid="interviewer-line-ref"
            onClick={() => requestLineHighlight(message.lineRef as number)}
            className="mt-1 rounded border border-[var(--color-border-strong)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-info-text)] hover:bg-[var(--color-hover-overlay)]"
          >
            line {message.lineRef}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Chat surface for the AI interviewer: transcript, replies, end-interview. */
export function InterviewerPanel({
  enabled,
  focusAfterToggle = false,
  phase,
  transcript,
  problemId = null,
  viewerRole = "candidate",
  error,
  scorecardPending,
  hasScorecard = false,
  onViewScorecard,
  viewScorecardRef,
  connected,
  canToggle,
  isInterviewEnded = false,
  onRequestStart,
  onRequestTurnOff,
  onSendMessage,
  onRequestEnd,
  onSeen,
  draft: controlledDraft,
  onDraftChange,
}: InterviewerPanelProps) {
  const [localDraft, setLocalDraft] = useState("");
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const scrollRef = useRef<HTMLDivElement>(null);
  const { messages, hiddenCount } = selectVisibleTranscript(transcript, problemId);
  // R-24: the control that last had focus. When a state change removes it, focus moves on.
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const phaseLabelRef = useRef<HTMLSpanElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const offTextRef = useRef<HTMLParagraphElement>(null);

  const trackFocus = {
    onFocus: (event: FocusEvent<HTMLElement>) => {
      lastFocusedRef.current = event.currentTarget;
    },
    // Focus that moves to another element, such as a confirm, forgets the control. A removed
    // control reports no next element, so it's kept for the effect below.
    onBlur: (event: FocusEvent) => {
      if (event.relatedTarget !== null) lastFocusedRef.current = null;
    },
  };

  // AC-M20d, AC-XF3: after the AI comes on, goes off or wraps up, focus that was on a removed
  // control goes to the phase label, or in the off state to Start or the AI tab's text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on the changes that remove controls
  useLayoutEffect(() => {
    if (!focusAfterToggle) {
      if (!lastFocusedRef.current || lastFocusedRef.current.isConnected) return;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
    }
    lastFocusedRef.current = null;
    const target = enabled ? phaseLabelRef.current : (startRef.current ?? offTextRef.current);
    target?.focus();
  }, [enabled, phase, isInterviewEnded, canToggle, focusAfterToggle]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on new messages
  useEffect(() => {
    const element = scrollRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages.length, scorecardPending]);

  // Clear the unread badge whenever the panel is visible and messages arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run per message
  useEffect(() => {
    onSeen();
  }, [onSeen, transcript.length]);

  const handleSend = () => {
    const text = draft.trim();
    if (!text) return;
    onSendMessage(text);
    setDraft("");
  };

  if (!enabled) {
    return (
      <div className="flex h-full flex-col overflow-y-auto p-6 text-center">
        <div className="my-auto flex shrink-0 flex-col items-center gap-3">
          <Bot size={24} className="text-[var(--color-text-tertiary)]" aria-hidden="true" />
          <p
            ref={offTextRef}
            tabIndex={-1}
            className="max-w-sm text-sm text-[var(--color-text-secondary)]"
          >
            {isInterviewEnded
              ? "The interview has ended."
              : viewerRole === "peer"
                ? "The AI interviewer watches your code as you type, asks the questions a real interviewer would, and scores the session when you end it."
                : viewerRole === "interviewer"
                  ? "The AI interviewer watches the candidate's code as they type, asks them the questions a real interviewer would, and scores the candidate when the interview ends."
                  : "The AI interviewer watches your code as you type, asks the questions a real interviewer would, and scores your interview when you finish."}
          </p>
          {isInterviewEnded ? null : canToggle ? (
            <button
              ref={startRef}
              type="button"
              data-testid="interviewer-enable-button"
              onClick={onRequestStart}
              disabled={!connected}
              className="ui-flat-button shrink-0 px-3 py-1.5 text-xs"
              {...trackFocus}
            >
              Start AI interview
            </button>
          ) : (
            <p className="text-xs text-[var(--color-text-tertiary)]">
              Only the interviewer can enable the AI interviewer in this room.
            </p>
          )}
          {error ? (
            <p role="alert" className="text-xs text-[var(--color-error-text)]">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" data-testid="interviewer-panel">
      {/* AC-M20e: the label and the buttons wrap to a second row when they don't fit. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-border-subtle)] px-3 py-2">
        <span
          ref={phaseLabelRef}
          tabIndex={-1}
          className="mr-auto text-xs text-[var(--color-text-secondary)]"
        >
          {PHASE_LABELS[phase]}
        </span>
        {hasScorecard && onViewScorecard ? (
          <button
            type="button"
            data-testid="interviewer-view-scorecard-button"
            ref={viewScorecardRef}
            onClick={onViewScorecard}
            className="ui-ghost-button px-0 py-1 text-xs"
          >
            <ClipboardList size={12} aria-hidden="true" />
            View scorecard
          </button>
        ) : null}
        {canToggle ? (
          <button
            type="button"
            data-testid="interviewer-turn-off-button"
            onClick={onRequestTurnOff}
            disabled={!connected || scorecardPending}
            className="ui-ghost-button px-0 py-1 text-xs"
            {...trackFocus}
          >
            <Power size={12} aria-hidden="true" />
            Turn off AI interviewer
          </button>
        ) : null}
        {phase !== "wrapped" && canToggle ? (
          <button
            type="button"
            data-testid="interviewer-end-button"
            onClick={onRequestEnd}
            disabled={!connected || scorecardPending}
            className="ui-ghost-button px-0 py-1 text-xs"
            {...trackFocus}
          >
            <CircleStop size={12} aria-hidden="true" />
            End interview
          </button>
        ) : null}
      </div>

      <div ref={scrollRef} className="flex-1 space-y-2 overflow-y-auto p-3">
        {hiddenCount > 0 ? (
          <p
            data-testid="interviewer-earlier-hidden"
            className="border-b border-[var(--color-border-subtle)] pb-2 text-center text-xs text-[var(--color-text-tertiary)]"
          >
            Earlier messages hidden
          </p>
        ) : null}
        {messages.map((message) => (
          <MessageBubble key={message.id} message={message} />
        ))}
        {/* Stays mounted, so screen readers announce the text when it is added. */}
        <div
          role="status"
          data-testid="interviewer-scorecard-status"
          className="flex items-center gap-1.5 text-xs text-[var(--color-text-tertiary)]"
        >
          {scorecardPending ? (
            <>
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              <span>
                {viewerRole === "interviewer"
                  ? "Compiling the candidate's scorecard..."
                  : "Compiling your scorecard..."}
              </span>
            </>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-xs text-[var(--color-error-text)]">
            {error}
          </p>
        ) : null}
      </div>

      {phase !== "wrapped" && viewerRole !== "interviewer" ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-[var(--color-border-subtle)] p-3">
          <input
            type="text"
            data-testid="interviewer-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Plain Enter only: Cmd/Ctrl+Enter belongs to the Run shortcut.
              if (
                event.key !== "Enter" ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey ||
                event.nativeEvent.isComposing
              ) {
                return;
              }
              event.preventDefault();
              handleSend();
            }}
            placeholder="Explain your thinking..."
            maxLength={1000}
            disabled={!connected}
            className="ui-line-control flex-1 text-sm"
          />
          <button
            type="button"
            data-testid="interviewer-send-button"
            onClick={handleSend}
            disabled={!connected || !draft.trim()}
            aria-label="Send message"
            className="ui-flat-button px-2.5 py-1.5"
          >
            <Send size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

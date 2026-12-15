import type { PendingHintRequest, RoomMode } from "@codeshare/shared";
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderInlineCode } from "./InlineCode.tsx";

export interface ProblemHintStatusProps {
  hintsUsed: number;
  hintLimit: number;
  pendingHintRequest: PendingHintRequest | null;
  hintDeadline?: number | null;
  approveButton?: Ref<HTMLButtonElement>;
  isHintStreaming: boolean;
  executionInProgress: boolean;
  /** The delivered hints, in delivery order. */
  hintTexts: string[];
  /** The AI hint streaming now, shown under the next label. */
  streamingHintText: string;
  currentUserId: string | null;
  mode: RoomMode;
  onRequestHint: () => void;
  onApproveHint: (requestId: string) => void;
  onDenyHint: (requestId: string) => void;
}

export function ProblemHintStatus({
  hintsUsed,
  hintLimit,
  pendingHintRequest,
  hintDeadline,
  approveButton,
  isHintStreaming,
  executionInProgress,
  hintTexts,
  streamingHintText,
  currentUserId,
  mode,
  onRequestHint,
  onApproveHint,
  onDenyHint,
}: ProblemHintStatusProps) {
  const seconds = useSecondsLeft(pendingHintRequest ? hintDeadline : null);
  const isRequester = pendingHintRequest?.requestedBy === currentUserId;
  const hintsRemaining = remainingHints(hintsUsed, hintLimit);
  const canRequestHint =
    !pendingHintRequest && !isHintStreaming && !executionInProgress && hintsRemaining > 0;

  const requestButton = useRef<HTMLButtonElement>(null);
  const hintCount = useRef<HTMLParagraphElement>(null);
  const consentHadFocus = useRef(false);
  const consentFocusHandlers = {
    onFocus: () => {
      consentHadFocus.current = true;
    },
    onBlur: () => {
      consentHadFocus.current = false;
    },
  };
  useLayoutEffect(() => {
    if (pendingHintRequest || !consentHadFocus.current) return;
    consentHadFocus.current = false;
    if (document.activeElement !== document.body) return;
    // Approval can immediately consume the final hint or start a stream.
    const target = canRequestHint ? requestButton.current : hintCount.current;
    target?.focus();
  }, [pendingHintRequest, canRequestHint]);

  if (mode !== "collaboration") {
    return (
      <div
        className="border-y border-[var(--color-border-subtle)] py-4"
        data-testid="interview-hint-notice"
      >
        <p className="text-sm text-[var(--color-text-tertiary)]">
          Hints are not available in interview mode.
        </p>
      </div>
    );
  }

  const status = hintStatus({
    isRequester: pendingHintRequest !== null && isRequester,
    hasPendingRequest: pendingHintRequest !== null,
    isHintStreaming,
    executionInProgress,
    hintsRemaining,
  });

  return (
    <>
      {/* AC-L39a: the hint row and its status line share 1 block, and the line is always
          in the page with the height of 1 text line, so the description below never moves. */}
      <div>
        <div className="flex items-center justify-between gap-3 border-y border-[var(--color-border-subtle)] py-4">
          <p ref={hintCount} tabIndex={-1} className="text-sm text-[var(--color-text-secondary)]">
            Hints remaining: {hintsRemaining}/{hintLimit}
          </p>
          <button
            type="button"
            ref={requestButton}
            data-testid="request-hint-button"
            className="ui-outline-button px-3 py-1.5 text-xs"
            disabled={!canRequestHint}
            onClick={onRequestHint}
          >
            Request hint
          </button>
        </div>
        {/* R-8: always mounted, so each new status text is announced. */}
        <p
          title={status ? STATUS_TEXT[status] : undefined}
          data-testid="hint-status-line"
          className={`mt-2 min-h-5 flex text-sm ${
            status === "waiting"
              ? "text-[var(--color-warning-text)]"
              : "text-[var(--color-text-tertiary)]"
          }`}
        >
          <span role="status" aria-live="polite" className="truncate">
            {status ? STATUS_TEXT[status] : null}
          </span>
          {status === "waiting" && seconds !== null && (
            <span className="shrink-0 whitespace-pre"> {seconds} s left.</span>
          )}
        </p>
      </div>

      {pendingHintRequest && !isRequester && (
        <div className="border-l border-[var(--color-info)] pl-4">
          <div data-testid="hint-consent-card">
            <p className="text-sm text-[var(--color-info-text)]">
              <span>Your partner wants a hint.</span>
              {seconds !== null && ` ${seconds} s left.`}
            </p>
            <div className="mt-3 flex gap-4">
              <button
                type="button"
                {...consentFocusHandlers}
                data-testid="approve-hint-button"
                ref={approveButton}
                className="ui-flat-button px-3 py-1.5 text-xs"
                onClick={() => onApproveHint(pendingHintRequest.requestId)}
              >
                Approve
              </button>
              {/* Tailwind wraps `hover:` in `@media (hover: hover)`. The
                  `[&:hover]:` copy keeps the hover color where a browser
                  reports no hover support, as `.ui-ghost-button:hover` does. */}
              <button
                type="button"
                {...consentFocusHandlers}
                data-testid="deny-hint-button"
                className="ui-ghost-button px-0 py-1.5 text-xs text-[var(--color-info-text)] hover:text-[var(--color-text-primary)] [&:hover]:text-[var(--color-text-primary)] motion-reduce:transition-none"
                onClick={() => onDenyHint(pendingHintRequest.requestId)}
              >
                Deny
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AC-M3c: no live region here. The page announces a live hint once (AC-M9c), and the
          streaming text isn't read chunk by chunk. */}
      {hintTexts.map((text, index) => (
        <HintBlock
          // The list only grows at its end for 1 problem, so the position is stable.
          // biome-ignore lint/suspicious/noArrayIndexKey: hints have no id, and the order is fixed
          key={index}
          number={index + 1}
        >
          {renderInlineCode(text)}
        </HintBlock>
      ))}
      {isHintStreaming && streamingHintText.length > 0 && (
        <HintBlock number={hintTexts.length + 1}>
          {renderInlineCode(streamingHintText, { isStreaming: true })}
          <span
            aria-hidden="true"
            className="ml-1 inline-block h-4 w-2 animate-pulse rounded-sm bg-[var(--color-accent)] align-middle"
          />
        </HintBlock>
      )}
    </>
  );
}

/** Tick on second boundaries, using the actual deadline even after a background tab wakes up. */
function useSecondsLeft(deadline: number | null | undefined) {
  const [, tick] = useState(0);
  const remaining = deadline == null ? null : Math.max(0, deadline - Date.now());
  useEffect(() => {
    if (!remaining) return;
    const timer = window.setTimeout(() => tick((n) => n + 1), remaining % 1000 || 1000);
    return () => window.clearTimeout(timer);
  }, [remaining]);
  return remaining === null ? null : Math.ceil(remaining / 1000);
}

function HintBlock({ number, children }: { number: number; children: ReactNode }) {
  return (
    <div className="border-l border-[var(--color-border-subtle)] pl-4">
      <p className="text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
        Hint {number}
      </p>
      <div
        className="mt-1 text-sm leading-7 text-[var(--color-text-secondary)]"
        data-testid="hint-output"
      >
        {children}
      </div>
    </div>
  );
}

type HintStatus = "waiting" | "allUsed" | "executing";

const STATUS_TEXT: Record<HintStatus, string> = {
  waiting: "Waiting for partner's approval.",
  allUsed: "All hints used",
  executing: "Finish the current execution before requesting a hint.",
};

// The conditions can't hold at the same time, so the line shows at most 1 text.
function hintStatus({
  isRequester,
  hasPendingRequest,
  isHintStreaming,
  executionInProgress,
  hintsRemaining,
}: {
  isRequester: boolean;
  hasPendingRequest: boolean;
  isHintStreaming: boolean;
  executionInProgress: boolean;
  hintsRemaining: number;
}): HintStatus | null {
  if (hasPendingRequest) return isRequester ? "waiting" : null;
  if (isHintStreaming) return null;
  if (hintsRemaining === 0) return "allUsed";
  if (executionInProgress) return "executing";
  return null;
}

function remainingHints(hintsUsed: number, hintLimit: number): number {
  return Math.max(hintLimit - hintsUsed, 0);
}

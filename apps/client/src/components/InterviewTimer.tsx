import { INTERVIEW_TIMER_LIMITS, interviewTargetMinutesSchema } from "@codeshare/shared";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import {
  formatElapsed,
  type InterviewTimerInput,
  parseInterviewTimerState,
  useInterviewTimer,
} from "../hooks/useInterviewTimer.ts";

const { MIN_TARGET_MINUTES, MAX_TARGET_MINUTES } = INTERVIEW_TIMER_LIMITS;
const RANGE_MESSAGE = `Enter a whole number from ${MIN_TARGET_MINUTES} to ${MAX_TARGET_MINUTES}.`;
const DIGITS_ONLY = /^\d+$/;

export interface InterviewTimerProps extends InterviewTimerInput {
  interviewTargetMinutes?: number | null;
  /** Only the interviewer gets the target control; the server checks the role too. */
  canSetTarget: boolean;
  onSetTarget: (minutes: number) => void;
  /**
   * Hides the Target button, for the phone header where the menu opens the form instead. The
   * caller then controls the form with isTargetFormOpen and onTargetFormOpenChange.
   */
  isTargetButtonHidden?: boolean;
  isTargetFormOpen?: boolean;
  onTargetFormOpenChange?: (isOpen: boolean) => void;
  /** Where focus goes when the form closes and there is no Target button. */
  targetReturnFocusRef?: RefObject<HTMLElement | null>;
  /** The "Ended" label, so the header can move focus to it after End (AC-L53a). */
  endedLabelRef?: RefObject<HTMLSpanElement | null>;
}

/**
 * The shared interview timer and its target. Both come from room state, so a set target only
 * shows once the server confirms it.
 */
export function InterviewTimer({
  canSetTarget,
  onSetTarget,
  isTargetButtonHidden = false,
  isTargetFormOpen,
  onTargetFormOpenChange,
  targetReturnFocusRef,
  endedLabelRef,
  ...fields
}: InterviewTimerProps) {
  const { interviewStartedAt, interviewEndedAt, interviewElapsedMs, interviewTargetMinutes } =
    parseInterviewTimerState({ ...fields });
  const { isStarted, isRunning, elapsedMs } = useInterviewTimer({
    interviewStartedAt,
    interviewEndedAt,
    interviewElapsedMs,
  });
  const isEnded = isStarted && !isRunning;
  const target = interviewTargetMinutes;
  const isOverTarget = target !== null && elapsedMs >= target * 60_000;
  const isControlShown = canSetTarget && !isEnded;

  if (!isStarted && target === null && !isControlShown) return null;

  return (
    <div
      className="relative flex shrink-0 items-center gap-2 text-xs"
      data-testid="interview-timer"
    >
      {isStarted && (
        <span
          role="timer"
          aria-label={`Interview time ${formatElapsed(elapsedMs)}${isEnded ? ", ended" : ""}${
            isOverTarget ? `, past the ${target} min target` : ""
          }`}
          className={`font-mono tabular-nums ${
            isOverTarget ? "text-[var(--color-warning-text)]" : "text-[var(--color-text-primary)]"
          }`}
        >
          {formatElapsed(elapsedMs)}
        </span>
      )}
      {isEnded && (
        // Focusable from script only, so End can leave focus here when its button goes.
        <span
          ref={endedLabelRef}
          tabIndex={-1}
          className="whitespace-nowrap text-[var(--color-text-secondary)]"
          data-testid="interview-ended"
        >
          Ended
        </span>
      )}
      {target !== null && (
        // Visually hidden below 350 px so the phone header fits, and below 640 px after the end to
        // make room for "Ended"; screen readers still read it.
        <span
          className={`whitespace-nowrap text-[var(--color-text-tertiary)] max-[350px]:sr-only${
            isEnded ? " max-sm:sr-only" : ""
          }`}
          data-testid="interview-target"
        >
          {isStarted ? `/ ${target} min` : `Target ${target} min`}
        </span>
      )}
      {isControlShown && (
        <TargetControl
          hasTarget={target !== null}
          onSetTarget={onSetTarget}
          isButtonHidden={isTargetButtonHidden}
          isOpen={isTargetFormOpen}
          onOpenChange={onTargetFormOpenChange}
          returnFocusRef={targetReturnFocusRef}
        />
      )}
    </div>
  );
}

function TargetControl({
  hasTarget,
  onSetTarget,
  isButtonHidden,
  isOpen: controlledIsOpen,
  onOpenChange,
  returnFocusRef,
}: {
  hasTarget: boolean;
  onSetTarget: (minutes: number) => void;
  isButtonHidden: boolean;
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const [uncontrolledIsOpen, setUncontrolledIsOpen] = useState(false);
  const isOpen = controlledIsOpen ?? uncontrolledIsOpen;
  const formRef = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const errorId = useId();

  function setIsOpen(next: boolean) {
    setUncontrolledIsOpen(next);
    onOpenChange?.(next);
  }

  function reset() {
    setValue("");
    setError(null);
  }

  function close() {
    setIsOpen(false);
    reset();
    (buttonRef.current ?? returnFocusRef?.current)?.focus();
  }

  // Latest close-without-focus, so the outside-click listener never sees a stale callback.
  const dismissRef = useRef(() => {});
  dismissRef.current = () => {
    setIsOpen(false);
    reset();
  };

  useEffect(() => {
    if (!isOpen) return;
    inputRef.current?.focus();

    // A click outside the form and the Target button closes it, like the header menu.
    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (formRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      dismissRef.current();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isOpen]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = value.trim();
    // Digits only, so "7.5", "1e1" and "+10" never pass as numbers (AC-L49).
    const parsed = interviewTargetMinutesSchema.safeParse(Number(trimmed));
    if (!DIGITS_ONLY.test(trimmed) || !parsed.success) {
      setError(RANGE_MESSAGE);
      return;
    }
    onSetTarget(parsed.data);
    close();
  }

  return (
    <>
      {!isButtonHidden && (
        <button
          ref={buttonRef}
          type="button"
          aria-label={hasTarget ? "Change interview target" : "Add interview target"}
          aria-expanded={isOpen}
          onClick={() => (isOpen ? close() : setIsOpen(true))}
          className="whitespace-nowrap text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
        >
          {hasTarget ? "Change target" : "Add target"}
        </button>
      )}
      {isOpen && (
        <form
          ref={formRef}
          noValidate
          aria-label="Interview target"
          onSubmit={handleSubmit}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
          onBlur={(event) => {
            // Focus moving out of the form, other than to the Target button, closes it.
            const next = event.relatedTarget;
            if (next instanceof Node && formRef.current?.contains(next)) return;
            if (next instanceof Node && buttonRef.current?.contains(next)) return;
            if (next === null) return;
            dismissRef.current();
          }}
          // From the room menu there's no Target button to hang under, so the form sits
          // under the header, 16 px from the right edge, inside the viewport (AC-L25).
          className={`ui-select-menu z-20 flex flex-col gap-2 p-3 ${
            isButtonHidden
              ? "fixed top-14 right-4 w-[min(14rem,calc(100vw-2rem))]"
              : "absolute top-full right-0 mt-2 w-56"
          }`}
        >
          <label className="flex flex-col gap-1 text-[var(--color-text-secondary)]">
            Target minutes
            <input
              ref={inputRef}
              type="number"
              inputMode="numeric"
              min={MIN_TARGET_MINUTES}
              max={MAX_TARGET_MINUTES}
              step={1}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError(null);
              }}
              aria-invalid={error !== null}
              aria-describedby={error ? errorId : undefined}
              className="rounded-[var(--radius-md)] border border-[var(--color-border-subtle)] bg-transparent px-2 py-1 text-[var(--color-text-primary)]"
            />
          </label>
          {error && (
            <p id={errorId} role="alert" className="text-[var(--color-warning-text)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={close}
              className="min-w-6 px-3 text-[var(--color-text-secondary)]"
            >
              Cancel
            </button>
            <button type="submit" className="min-w-6 px-3 text-[var(--color-accent-text)]">
              Set
            </button>
          </div>
        </form>
      )}
    </>
  );
}

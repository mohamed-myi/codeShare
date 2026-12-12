import { INTERVIEW_TIMER_LIMITS, interviewTargetMinutesSchema } from "@codeshare/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  formatElapsed,
  type InterviewTimerInput,
  parseInterviewTimerState,
  useInterviewTimer,
} from "../hooks/useInterviewTimer.ts";

const { MIN_TARGET_MINUTES, MAX_TARGET_MINUTES } = INTERVIEW_TIMER_LIMITS;
const RANGE_MESSAGE = `Enter ${MIN_TARGET_MINUTES} to ${MAX_TARGET_MINUTES} minutes.`;

export interface InterviewTimerProps extends InterviewTimerInput {
  interviewTargetMinutes?: number | null;
  /** Only the interviewer gets the target control; the server checks the role too. */
  canSetTarget: boolean;
  onSetTarget: (minutes: number) => void;
}

/**
 * The shared interview timer and its target. Both come from room state, so a set target only
 * shows once the server confirms it.
 */
export function InterviewTimer({ canSetTarget, onSetTarget, ...fields }: InterviewTimerProps) {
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
          aria-label={`Interview time ${formatElapsed(elapsedMs)}${isEnded ? ", ended" : ""}`}
          className={`font-[var(--font-family-mono)] tabular-nums ${
            isOverTarget ? "text-[var(--color-warning-text)]" : "text-[var(--color-text-primary)]"
          }`}
        >
          {formatElapsed(elapsedMs)}
        </span>
      )}
      {target !== null && (
        <span className="text-[var(--color-text-tertiary)]" data-testid="interview-target">
          / {target} min
        </span>
      )}
      {isControlShown && <TargetControl hasTarget={target !== null} onSetTarget={onSetTarget} />}
    </div>
  );
}

function TargetControl({
  hasTarget,
  onSetTarget,
}: {
  hasTarget: boolean;
  onSetTarget: (minutes: number) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const errorId = useId();

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  function close() {
    setIsOpen(false);
    setValue("");
    setError(null);
    buttonRef.current?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = interviewTargetMinutesSchema.safeParse(Number(value.trim()));
    if (value.trim() === "" || !parsed.success) {
      setError(RANGE_MESSAGE);
      return;
    }
    onSetTarget(parsed.data);
    close();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={hasTarget ? "Change interview target" : "Add interview target"}
        aria-expanded={isOpen}
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        className="text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
      >
        Target
      </button>
      {isOpen && (
        <form
          noValidate
          onSubmit={handleSubmit}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
          className="absolute top-full right-0 z-20 mt-2 flex w-56 flex-col gap-2 rounded border border-[var(--color-border-subtle)] bg-[var(--color-bg-primary)] p-3 shadow-lg"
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
              className="rounded border border-[var(--color-border-subtle)] bg-transparent px-2 py-1 text-[var(--color-text-primary)]"
            />
          </label>
          {error && (
            <p id={errorId} role="alert" className="text-[var(--color-warning-text)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={close} className="text-[var(--color-text-secondary)]">
              Cancel
            </button>
            <button type="submit" className="text-[var(--color-accent-text)]">
              Set
            </button>
          </div>
        </form>
      )}
    </>
  );
}

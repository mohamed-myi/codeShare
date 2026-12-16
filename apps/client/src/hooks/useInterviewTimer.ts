import { interviewTimerStateSchema } from "@codeshare/shared";
import { useEffect, useState } from "react";

/** How often a running timer re-renders. Under a second, so no shown second is skipped. */
const TICK_MS = 250;

export interface InterviewTimerInput {
  /** Absent from older servers; treated as not started. */
  interviewStartedAt?: string | null;
  interviewEndedAt?: string | null;
  /** Measured by the server when it sent the state. */
  interviewElapsedMs?: number;
}

export interface ParsedInterviewTimer {
  interviewStartedAt: string | null;
  interviewEndedAt: string | null;
  interviewElapsedMs: number;
  interviewTargetMinutes: number | null;
}

const NOT_STARTED: ParsedInterviewTimer = {
  interviewStartedAt: null,
  interviewEndedAt: null,
  interviewElapsedMs: 0,
  interviewTargetMinutes: null,
};

// Older servers omit the fields, so each one is optional.
const roomTimerSchema = interviewTimerStateSchema.partial();

/**
 * Validates the timer fields from room state. Any invalid field makes the whole timer read as not
 * started with no target, so a bad state never shows a wrong time.
 */
export function parseInterviewTimerState(fields: Record<string, unknown>): ParsedInterviewTimer {
  const parsed = roomTimerSchema.safeParse({
    interviewStartedAt: fields.interviewStartedAt,
    interviewEndedAt: fields.interviewEndedAt,
    interviewElapsedMs: fields.interviewElapsedMs,
    interviewTargetMinutes: fields.interviewTargetMinutes,
  });
  if (!parsed.success) return NOT_STARTED;
  return {
    interviewStartedAt: parsed.data.interviewStartedAt ?? null,
    interviewEndedAt: parsed.data.interviewEndedAt ?? null,
    interviewElapsedMs: parsed.data.interviewElapsedMs ?? 0,
    interviewTargetMinutes: parsed.data.interviewTargetMinutes ?? null,
  };
}

export interface InterviewTimerView {
  /** False before the first problem pick. */
  isStarted: boolean;
  /** True from the first pick until End interview. */
  isRunning: boolean;
  elapsedMs: number;
}

interface Base {
  key: string;
  elapsedMs: number;
  /** The local clock when this base arrived. Only differences of it are used. */
  receivedAt: number;
}

/**
 * The interview's elapsed time. Each room state carries the server's measured elapsed time; the
 * timer counts up from it using only the time passed locally since that state arrived, so a wrong
 * local clock never changes what is shown.
 */
export function useInterviewTimer({
  interviewStartedAt,
  interviewEndedAt,
  interviewElapsedMs,
}: InterviewTimerInput): InterviewTimerView {
  const isStarted = typeof interviewStartedAt === "string";
  const isRunning = isStarted && !interviewEndedAt;
  const serverElapsedMs = isStarted ? Math.max(0, interviewElapsedMs ?? 0) : 0;
  const key = timerBaseKey({ interviewStartedAt, interviewEndedAt, interviewElapsedMs });

  const [base, setBase] = useState<Base>(() => ({
    key,
    elapsedMs: serverElapsedMs,
    receivedAt: Date.now(),
  }));
  const [now, setNow] = useState(() => Date.now());

  // A new room state re-bases the timer during render, so the new time shows at once.
  let current = base;
  if (base.key !== key) {
    current = { key, elapsedMs: serverElapsedMs, receivedAt: Date.now() };
    setBase(current);
  }

  useEffect(() => {
    if (!isRunning) return;
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [isRunning]);

  const elapsedMs = isRunning
    ? current.elapsedMs + Math.max(0, now - current.receivedAt)
    : current.elapsedMs;

  return { isStarted, isRunning, elapsedMs };
}

/** Changes with each room state that re-bases the timer, never with a local tick. */
export function timerBaseKey({
  interviewStartedAt,
  interviewEndedAt,
  interviewElapsedMs,
}: InterviewTimerInput): string {
  const isStarted = typeof interviewStartedAt === "string";
  const serverElapsedMs = isStarted ? Math.max(0, interviewElapsedMs ?? 0) : 0;
  return `${interviewStartedAt ?? ""}|${interviewEndedAt ?? ""}|${serverElapsedMs}`;
}

/** "M:SS"; minutes keep growing past 59. */
export function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

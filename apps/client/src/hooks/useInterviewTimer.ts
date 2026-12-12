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
  const key = `${interviewStartedAt ?? ""}|${interviewEndedAt ?? ""}|${serverElapsedMs}`;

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

/** "M:SS"; minutes keep growing past 59. */
export function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

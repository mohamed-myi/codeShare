import { useEffect, useRef } from "react";
import { useNotify } from "../providers/NoticeProvider.tsx";
import {
  type InterviewTimerInput,
  parseInterviewTimerState,
  timerBaseKey,
  useInterviewTimer,
} from "./useInterviewTimer.ts";

interface LastTick {
  baseKey: string;
  target: number | null;
  isOverTarget: boolean;
}

/**
 * Notifies "Target time reached (5 min)" once when the running timer ticks past the target
 * (AC-L51a). Only a tick counts: a page that loads past the target, a room state that moves the
 * time past it, and a new target below the time so far change the base key or the target, so
 * they give no notice. A later, higher target can notify again.
 */
export function useTargetReachedNotice(
  fields: InterviewTimerInput & { interviewTargetMinutes?: number | null },
): void {
  const notify = useNotify();
  const { interviewStartedAt, interviewEndedAt, interviewElapsedMs, interviewTargetMinutes } =
    parseInterviewTimerState({ ...fields });
  const timer = { interviewStartedAt, interviewEndedAt, interviewElapsedMs };
  const { isRunning, elapsedMs } = useInterviewTimer(timer);
  const baseKey = timerBaseKey(timer);
  const target = interviewTargetMinutes;
  const isOverTarget = target !== null && elapsedMs >= target * 60_000;
  const last = useRef<LastTick | null>(null);

  useEffect(() => {
    const previous = last.current;
    last.current = { baseKey, target, isOverTarget };
    if (!previous || !isRunning || target === null) return;
    if (previous.baseKey !== baseKey || previous.target !== target) return;
    if (!previous.isOverTarget && isOverTarget) {
      notify({ kind: "info", text: `Target time reached (${target} min)` });
    }
  }, [baseKey, target, isOverTarget, isRunning, notify]);
}

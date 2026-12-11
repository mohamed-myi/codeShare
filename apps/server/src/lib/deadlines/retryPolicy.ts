import type { Logger } from "pino";
import type { Deadline } from "./deadline.js";
import { deadlineLogFields } from "./handlerSlots.js";

/** A failing handler is retried with capped backoff and never dropped. */
export interface RetryPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
  /** From this many failed attempts on, failures log at error level. */
  failuresBeforeError: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  failuresBeforeError: 5,
};

export function retryPolicy(overrides: Partial<RetryPolicy> = {}): RetryPolicy {
  return { ...DEFAULT_RETRY_POLICY, ...overrides };
}

/** `attempts` counts failed attempts so far, from 1. */
export function retryDelayMs(policy: RetryPolicy, attempts: number): number {
  const exponent = Math.min(Math.max(0, attempts - 1), 30);
  return Math.min(policy.baseDelayMs * 2 ** exponent, policy.maxDelayMs);
}

export interface HandlerFailure {
  logger: Logger;
  policy: RetryPolicy;
  deadline: Deadline;
  attempts: number;
  retryInMs: number;
  error: unknown;
}

export function logHandlerFailure(failure: HandlerFailure): void {
  const fields = {
    event: "deadline_handler_failed",
    ...deadlineLogFields(failure.deadline),
    attempts: failure.attempts,
    retry_in_ms: failure.retryInMs,
    err: failure.error,
  };
  if (failure.attempts >= failure.policy.failuresBeforeError) {
    failure.logger.error(fields, "Deadline handler keeps failing; it will be retried");
    return;
  }
  failure.logger.warn(fields, "Deadline handler failed; it will be retried");
}

export function logHandlerTimedOut(
  failure: Pick<HandlerFailure, "logger" | "deadline" | "attempts">,
): void {
  failure.logger.error(
    {
      event: "deadline_handler_timed_out",
      ...deadlineLogFields(failure.deadline),
      attempts: failure.attempts,
    },
    "Deadline handler ran too long; its slot was freed and it will be retried",
  );
}

/** Lets one log through per interval and counts the ones it held back. */
export class LogThrottle {
  private readonly intervalMs: number;
  private lastAt = Number.NEGATIVE_INFINITY;
  private suppressed = 0;

  constructor(intervalMs: number) {
    this.intervalMs = intervalMs;
  }

  /** Returns the number held back since the last log, or undefined to skip this one. */
  take(now = Date.now()): number | undefined {
    if (now - this.lastAt < this.intervalMs) {
      this.suppressed += 1;
      return undefined;
    }
    const held = this.suppressed;
    this.lastAt = now;
    this.suppressed = 0;
    return held;
  }
}

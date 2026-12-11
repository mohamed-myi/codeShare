import type { Logger } from "pino";
import { roomCodeLogFields } from "../logger.js";
import type { Deadline, DeadlineHandler } from "./deadline.js";

export const DEFAULT_MAX_CONCURRENT_HANDLERS = 16;
export const DEFAULT_STOP_TIMEOUT_MS = 5_000;
/** Shorter than the Redis visibility timeout, so a hung handler frees its slot first. */
export const DEFAULT_HANDLER_TIMEOUT_MS = 10_000;

export class HandlerTimeoutError extends Error {
  override readonly name = "HandlerTimeoutError";
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Deadline handler didn't settle within ${timeoutMs}ms`);
    this.timeoutMs = timeoutMs;
  }
}

export function deadlineLogFields(deadline: Deadline): Record<string, string> {
  return { deadline_kind: deadline.kind, ...roomCodeLogFields(deadline.roomCode) };
}

export interface HandlerSlotsOptions {
  maxConcurrent: number;
  handlerTimeoutMs: number;
}

/** Caps how many handlers run at once, times them out, and lets stop() wait for them. */
export class HandlerSlots {
  private readonly running = new Set<Promise<void>>();
  private readonly timeoutTimers = new Set<NodeJS.Timeout>();
  private readonly max: number;
  private readonly handlerTimeoutMs: number;

  constructor(options: HandlerSlotsOptions) {
    this.max = options.maxConcurrent;
    this.handlerTimeoutMs = options.handlerTimeoutMs;
  }

  get free(): number {
    return Math.max(0, this.max - this.running.size);
  }

  get size(): number {
    return this.running.size;
  }

  /** `task` should handle its own errors. `onDone` runs after its slot is free again. */
  run(task: () => Promise<void>, onDone: () => void = () => undefined): void {
    const settle = () => {
      this.running.delete(promise);
      onDone();
    };
    const promise: Promise<void> = task().then(settle, settle);
    this.running.add(promise);
  }

  /**
   * Calls the handler. Rejects with HandlerTimeoutError when it runs too long, which frees
   * the slot; the handler itself keeps running. A synchronous throw becomes a rejection.
   */
  async callHandler(handler: DeadlineHandler, deadline: Deadline): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new HandlerTimeoutError(this.handlerTimeoutMs)),
        this.handlerTimeoutMs,
      );
      timer.unref();
      this.timeoutTimers.add(timer);
    });
    const handled = new Promise<void>((resolve) => resolve(handler(deadline)));
    try {
      await Promise.race([handled, timedOut]);
    } finally {
      clearTimeout(timer);
      if (timer) this.timeoutTimers.delete(timer);
    }
  }

  /** Resolves true when every running task finished within `timeoutMs`. */
  async waitForAll(timeoutMs: number): Promise<boolean> {
    if (this.running.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref();
    });
    try {
      return await Promise.race([Promise.all(this.running).then(() => true), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** For stop() after it gave up: clears the timers of handlers still running. */
  abandon(): void {
    for (const timer of this.timeoutTimers) clearTimeout(timer);
    this.timeoutTimers.clear();
  }
}

/** Waits for running handlers up to the bound, then gives up on the rest and logs it. */
export async function drainSlots(options: {
  slots: HandlerSlots;
  timeoutMs: number;
  logger: Logger;
}): Promise<void> {
  const { slots, timeoutMs, logger } = options;
  if (await slots.waitForAll(timeoutMs)) return;
  logger.warn(
    {
      event: "deadline_scheduler_stop_timed_out",
      in_flight_handlers: slots.size,
      stop_timeout_ms: timeoutMs,
    },
    "Deadline scheduler stopped before every handler finished",
  );
  slots.abandon();
}

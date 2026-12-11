import type { Logger } from "pino";
import { roomCodeLogFields } from "../logger.js";
import type { Deadline, DeadlineHandler } from "./deadline.js";

export const DEFAULT_MAX_CONCURRENT_HANDLERS = 16;
export const DEFAULT_STOP_TIMEOUT_MS = 5_000;

/** Calls the handler; a synchronous throw becomes a rejection. */
export function callHandler(handler: DeadlineHandler, deadline: Deadline): Promise<void> {
  return new Promise<void>((resolve) => resolve(handler(deadline)));
}

export function deadlineLogFields(deadline: Deadline): Record<string, string> {
  return { deadline_kind: deadline.kind, ...roomCodeLogFields(deadline.roomCode) };
}

/** Caps how many handlers run at once and lets stop() wait for them. */
export class HandlerSlots {
  private readonly running = new Set<Promise<void>>();
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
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
}

/** Logs when stop() gave up on handlers that were still running. */
export function logStopTimedOut(logger: Logger, slots: HandlerSlots, timeoutMs: number): void {
  logger.warn(
    {
      event: "deadline_scheduler_stop_timed_out",
      in_flight_handlers: slots.size,
      stop_timeout_ms: timeoutMs,
    },
    "Deadline scheduler stopped before every handler finished",
  );
}

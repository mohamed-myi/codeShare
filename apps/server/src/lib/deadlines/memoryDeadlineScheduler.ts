import { roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import {
  type Deadline,
  type DeadlineHandler,
  type DeadlineKey,
  type DeadlineScheduler,
  DeadlineSchedulerStateError,
  deadlineKeySchema,
  deadlineSchema,
} from "./deadline.js";
import { encodeDeadlineMember } from "./deadlineMember.js";
import {
  callHandler,
  DEFAULT_MAX_CONCURRENT_HANDLERS,
  DEFAULT_STOP_TIMEOUT_MS,
  deadlineLogFields,
  HandlerSlots,
  logStopTimedOut,
} from "./handlerSlots.js";

export interface RetryPolicy {
  /** Total calls, the first one included. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface MemoryDeadlineSchedulerOptions {
  logger: Logger;
  clock?: () => number;
  maxConcurrentHandlers?: number;
  stopTimeoutMs?: number;
  retry?: Partial<RetryPolicy>;
}

interface Entry {
  readonly key: string;
  readonly deadline: Deadline;
  failedAttempts: number;
  timer?: NodeJS.Timeout;
  /** Delay still left when the timer was capped at MAX_TIMER_DELAY_MS. */
  remainingMs: number;
}

const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 30_000 };
// Node fires longer timeouts after 1 ms.
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** One unref'd timer per deadline. State dies with the process; see DeadlineScheduler. */
export class MemoryDeadlineScheduler implements DeadlineScheduler {
  private readonly entries = new Map<string, Entry>();
  private readonly ready = new Set<Entry>();
  private readonly slots: HandlerSlots;
  private readonly logger: Logger;
  private readonly clock: () => number;
  private readonly retry: RetryPolicy;
  private readonly stopTimeoutMs: number;
  private handler: DeadlineHandler | undefined;
  private stopping: Promise<void> | undefined;

  constructor(options: MemoryDeadlineSchedulerOptions) {
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    this.retry = { ...DEFAULT_RETRY, ...options.retry };
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.slots = new HandlerSlots(options.maxConcurrentHandlers ?? DEFAULT_MAX_CONCURRENT_HANDLERS);
  }

  /** Deadlines stored and not yet completed, dropped or cancelled. */
  pendingCount(): number {
    return this.entries.size;
  }

  async schedule(input: Deadline): Promise<void> {
    const deadline = deadlineSchema.parse(input);
    if (this.stopping) return;
    const key = encodeDeadlineMember(deadline);
    this.remove(key);
    const entry: Entry = { key, deadline, failedAttempts: 0, remainingMs: 0 };
    this.entries.set(key, entry);
    this.arm(entry, deadline.dueAt - this.clock());
  }

  async cancel(input: DeadlineKey): Promise<void> {
    this.remove(encodeDeadlineMember(deadlineKeySchema.parse(input)));
  }

  async cancelRoom(roomCode: string): Promise<void> {
    const code = roomCodeSchema.parse(roomCode);
    for (const [key, entry] of this.entries) {
      if (entry.deadline.roomCode === code) this.remove(key);
    }
  }

  start(handler: DeadlineHandler): void {
    if (this.handler || this.stopping) {
      throw new DeadlineSchedulerStateError("A deadline scheduler can only start once");
    }
    this.handler = handler;
    this.dispatch();
  }

  stop(): Promise<void> {
    this.stopping ??= this.finishStop();
    return this.stopping;
  }

  private async finishStop(): Promise<void> {
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
    this.ready.clear();
    const isDone = await this.slots.waitForAll(this.stopTimeoutMs);
    if (!isDone) logStopTimedOut(this.logger, this.slots, this.stopTimeoutMs);
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.ready.delete(entry);
    this.entries.delete(key);
  }

  private isCurrent(entry: Entry): boolean {
    return this.entries.get(entry.key) === entry;
  }

  private arm(entry: Entry, delayMs: number): void {
    const delay = Math.min(Math.max(0, delayMs), MAX_TIMER_DELAY_MS);
    entry.remainingMs = Math.max(0, delayMs) - delay;
    entry.timer = setTimeout(() => this.onTimer(entry), delay);
    entry.timer.unref();
  }

  private onTimer(entry: Entry): void {
    entry.timer = undefined;
    if (!this.isCurrent(entry)) return;
    if (entry.remainingMs > 0) {
      this.arm(entry, entry.remainingMs);
      return;
    }
    this.ready.add(entry);
    this.dispatch();
  }

  private dispatch(): void {
    const handler = this.handler;
    if (!handler || this.stopping) return;
    for (const entry of this.ready) {
      if (this.slots.free === 0) return;
      this.ready.delete(entry);
      this.slots.run(
        () => this.runEntry(handler, entry),
        () => this.dispatch(),
      );
    }
  }

  private async runEntry(handler: DeadlineHandler, entry: Entry): Promise<void> {
    try {
      await callHandler(handler, entry.deadline);
    } catch (error) {
      this.onFailure(entry, error);
      return;
    }
    if (this.isCurrent(entry)) this.entries.delete(entry.key);
  }

  private onFailure(entry: Entry, error: unknown): void {
    // A newer schedule() or a cancel replaced this entry while it ran.
    if (!this.isCurrent(entry)) return;
    entry.failedAttempts += 1;
    const fields = { ...deadlineLogFields(entry.deadline), attempts: entry.failedAttempts };
    if (entry.failedAttempts >= this.retry.maxAttempts) {
      this.entries.delete(entry.key);
      this.logger.error(
        { event: "deadline_dropped", ...fields, err: error },
        "Deadline handler kept failing; the deadline was dropped",
      );
      return;
    }
    const retryInMs = Math.min(
      this.retry.baseDelayMs * 2 ** (entry.failedAttempts - 1),
      this.retry.maxDelayMs,
    );
    this.logger.warn(
      { event: "deadline_handler_failed", ...fields, retry_in_ms: retryInMs, err: error },
      "Deadline handler failed; it will be retried",
    );
    this.arm(entry, retryInMs);
  }
}

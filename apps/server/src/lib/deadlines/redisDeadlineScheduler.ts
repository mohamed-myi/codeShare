import { roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import { redisErrorLogFields } from "../redis/clients.js";
import type { RedisCommandClient } from "../reliabilityStore.js";
import {
  type Deadline,
  type DeadlineHandler,
  type DeadlineKey,
  type DeadlineScheduler,
  DeadlineSchedulerStateError,
  deadlineKeySchema,
  deadlineSchema,
} from "./deadline.js";
import { deadlineScriptKeys, encodeDeadlineMember } from "./deadlineMember.js";
import {
  DEFAULT_HANDLER_TIMEOUT_MS,
  DEFAULT_MAX_CONCURRENT_HANDLERS,
  DEFAULT_STOP_TIMEOUT_MS,
  drainSlots,
  HandlerSlots,
} from "./handlerSlots.js";
import { ClaimedDeadlines } from "./redisClaimedDeadlines.js";
import {
  CANCEL_ROOM_SCRIPT,
  CANCEL_SCRIPT,
  CLAIM_SCRIPT,
  cancelRoomReplySchema,
  DeadlineCommands,
  doneReplySchema,
  parseClaimReply,
  SCHEDULE_SCRIPT,
  scheduleReplySchema,
} from "./redisDeadlineScripts.js";
import { LogThrottle, type RetryPolicy, retryPolicy } from "./retryPolicy.js";

export interface RedisDeadlineSchedulerOptions {
  /** Owned by the caller, which connects and closes it. */
  client: RedisCommandClient;
  /** Longest wait for any reply; see withDeadline. */
  commandTimeoutMs: number;
  keyPrefix: string;
  logger: Logger;
  /** Instance clock, used only to turn `dueAt` into a delay. */
  clock?: () => number;
  pollIntervalMs?: number;
  batchSize?: number;
  /** How long a claimed deadline stays hidden from other pollers. */
  visibilityTimeoutMs?: number;
  /** Must be shorter than the visibility timeout. */
  handlerTimeoutMs?: number;
  maxConcurrentHandlers?: number;
  stopTimeoutMs?: number;
  retry?: Partial<RetryPolicy>;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_VISIBILITY_TIMEOUT_MS = 30_000;
const POLL_JITTER = 0.2;
const REPEATED_LOG_INTERVAL_MS = 60_000;

/**
 * Deadlines in a Redis sorted set, shared by every instance. Each instance polls, claims
 * due members by pushing their score past a visibility timeout, and removes a member after
 * its handler resolves. A failed or lost handler leaves the member due again later.
 */
export class RedisDeadlineScheduler implements DeadlineScheduler {
  private readonly redis: DeadlineCommands;
  private readonly claimed: ClaimedDeadlines;
  private readonly slots: HandlerSlots;
  private readonly skippedPollLogs = new LogThrottle(REPEATED_LOG_INTERVAL_MS);
  private readonly keyPrefix: string;
  private readonly logger: Logger;
  private readonly clock: () => number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly visibilityTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private handler: DeadlineHandler | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private currentPoll: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;

  constructor(options: RedisDeadlineSchedulerOptions) {
    this.visibilityTimeoutMs = options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const handlerTimeoutMs = options.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
    if (handlerTimeoutMs >= this.visibilityTimeoutMs) {
      throw new RangeError("handlerTimeoutMs must be shorter than visibilityTimeoutMs");
    }
    this.redis = new DeadlineCommands(options);
    this.keyPrefix = options.keyPrefix;
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.slots = new HandlerSlots({
      maxConcurrent: options.maxConcurrentHandlers ?? DEFAULT_MAX_CONCURRENT_HANDLERS,
      handlerTimeoutMs,
    });
    this.claimed = new ClaimedDeadlines({
      redis: this.redis,
      slots: this.slots,
      keyPrefix: this.keyPrefix,
      logger: this.logger,
      retry: retryPolicy(options.retry),
      repeatedLogIntervalMs: REPEATED_LOG_INTERVAL_MS,
    });
  }

  async schedule(input: Deadline): Promise<void> {
    const deadline = deadlineSchema.parse(input);
    // Only the delay crosses machines; the script adds it to the Redis clock.
    const delayMs = Math.max(0, deadline.dueAt - this.clock());
    await this.redis.runScript({
      operation: "deadline_schedule",
      script: SCHEDULE_SCRIPT,
      keys: deadlineScriptKeys(this.keyPrefix, deadline.roomCode),
      args: [encodeDeadlineMember(deadline), String(delayMs)],
      reply: scheduleReplySchema,
    });
  }

  async cancel(input: DeadlineKey): Promise<void> {
    const key = deadlineKeySchema.parse(input);
    await this.redis.runScript({
      operation: "deadline_cancel",
      script: CANCEL_SCRIPT,
      keys: deadlineScriptKeys(this.keyPrefix, key.roomCode),
      args: [encodeDeadlineMember(key)],
      reply: doneReplySchema,
    });
  }

  async cancelRoom(roomCode: string): Promise<void> {
    const code = roomCodeSchema.parse(roomCode);
    await this.redis.runScript({
      operation: "deadline_cancel_room",
      script: CANCEL_ROOM_SCRIPT,
      keys: deadlineScriptKeys(this.keyPrefix, code),
      args: [],
      reply: cancelRoomReplySchema,
    });
  }

  start(handler: DeadlineHandler): void {
    if (this.handler || this.stopping) {
      throw new DeadlineSchedulerStateError("A deadline scheduler can only start once");
    }
    this.handler = handler;
    this.scheduleNextPoll();
  }

  stop(): Promise<void> {
    this.stopping ??= this.finishStop();
    return this.stopping;
  }

  private async finishStop(): Promise<void> {
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    await this.currentPoll;
    await drainSlots({ slots: this.slots, timeoutMs: this.stopTimeoutMs, logger: this.logger });
  }

  /** The next poll starts one jittered interval after the last one ends, so polls never overlap. */
  private scheduleNextPoll(): void {
    if (this.stopping) return;
    const jitter = 1 - POLL_JITTER + Math.random() * 2 * POLL_JITTER;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined;
      this.currentPoll = this.pollOnce().finally(() => {
        this.currentPoll = undefined;
        this.scheduleNextPoll();
      });
    }, this.pollIntervalMs * jitter);
    this.pollTimer.unref();
  }

  /** Never rejects. */
  private async pollOnce(): Promise<void> {
    const handler = this.handler;
    if (!handler) return;
    const limit = Math.min(this.batchSize, this.slots.free);
    if (limit === 0) {
      this.logSkippedPoll();
      return;
    }
    let reply: unknown;
    try {
      reply = await this.redis.evalScript({
        operation: "deadline_claim",
        script: CLAIM_SCRIPT,
        keys: deadlineScriptKeys(this.keyPrefix),
        args: [String(limit), String(this.visibilityTimeoutMs)],
      });
    } catch (error) {
      this.logger.warn(
        { event: "deadline_poll_failed", ...redisErrorLogFields(error) },
        "Deadline poll failed; it runs again next interval",
      );
      return;
    }
    const members = parseClaimReply(reply);
    if (!members) {
      this.logger.warn(
        { event: "deadline_poll_failed", reason: "invalid_reply" },
        "Deadline claim reply was invalid; the claimed deadlines fire after the visibility timeout",
      );
      return;
    }
    // Claimed members run even when stop() started meanwhile, so they aren't held back.
    for (const member of members) this.slots.run(() => this.claimed.run(handler, member));
  }

  private logSkippedPoll(): void {
    const suppressed = this.skippedPollLogs.take();
    if (suppressed === undefined) return;
    this.logger.warn(
      {
        event: "deadline_poll_skipped",
        in_flight_handlers: this.slots.size,
        suppressed_logs: suppressed,
      },
      "Deadline poll skipped: every handler slot is busy",
    );
  }
}

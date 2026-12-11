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
import {
  deadlinesKey,
  decodeDeadlineMember,
  encodeDeadlineMember,
  type MemberDecodeResult,
  roomDeadlinesKey,
} from "./deadlineMember.js";
import {
  callHandler,
  DEFAULT_MAX_CONCURRENT_HANDLERS,
  DEFAULT_STOP_TIMEOUT_MS,
  deadlineLogFields,
  HandlerSlots,
  logStopTimedOut,
} from "./handlerSlots.js";
import {
  CANCEL_ROOM_SCRIPT,
  CANCEL_SCRIPT,
  CLAIM_SCRIPT,
  type ClaimedMember,
  COMPLETE_SCRIPT,
  cancelReplySchema,
  cancelRoomReplySchema,
  completeReplySchema,
  DeadlineCommands,
  parseClaimReply,
  SCHEDULE_SCRIPT,
  scheduleReplySchema,
} from "./redisDeadlineScripts.js";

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
  maxConcurrentHandlers?: number;
  stopTimeoutMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_VISIBILITY_TIMEOUT_MS = 30_000;
const POLL_JITTER = 0.2;

/**
 * Deadlines in a Redis sorted set, shared by every instance. Each instance polls, claims
 * due members by pushing their score past a visibility timeout, and removes a member after
 * its handler resolves. A failed or lost handler leaves the member due again later.
 */
export class RedisDeadlineScheduler implements DeadlineScheduler {
  private readonly redis: DeadlineCommands;
  private readonly keyPrefix: string;
  private readonly logger: Logger;
  private readonly clock: () => number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly visibilityTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly slots: HandlerSlots;
  private handler: DeadlineHandler | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private currentPoll: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;

  constructor(options: RedisDeadlineSchedulerOptions) {
    this.redis = new DeadlineCommands(options);
    this.keyPrefix = options.keyPrefix;
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.visibilityTimeoutMs = options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.slots = new HandlerSlots(options.maxConcurrentHandlers ?? DEFAULT_MAX_CONCURRENT_HANDLERS);
  }

  async schedule(input: Deadline): Promise<void> {
    const deadline = deadlineSchema.parse(input);
    // Only the delay crosses machines; the script adds it to the Redis clock.
    const delayMs = Math.max(0, deadline.dueAt - this.clock());
    await this.redis.runScript({
      operation: "deadline_schedule",
      script: SCHEDULE_SCRIPT,
      keys: this.keysFor(deadline.roomCode),
      args: [encodeDeadlineMember(deadline), String(delayMs)],
      reply: scheduleReplySchema,
    });
  }

  async cancel(input: DeadlineKey): Promise<void> {
    const key = deadlineKeySchema.parse(input);
    await this.redis.runScript({
      operation: "deadline_cancel",
      script: CANCEL_SCRIPT,
      keys: this.keysFor(key.roomCode),
      args: [encodeDeadlineMember(key)],
      reply: cancelReplySchema,
    });
  }

  async cancelRoom(roomCode: string): Promise<void> {
    const code = roomCodeSchema.parse(roomCode);
    await this.redis.runScript({
      operation: "deadline_cancel_room",
      script: CANCEL_ROOM_SCRIPT,
      keys: this.keysFor(code),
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
    const isDone = await this.slots.waitForAll(this.stopTimeoutMs);
    if (!isDone) logStopTimedOut(this.logger, this.slots, this.stopTimeoutMs);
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
    const limit = Math.min(this.batchSize, this.slots.free);
    if (!handler || limit === 0) return;
    let reply: unknown;
    try {
      reply = await this.redis.evalScript({
        operation: "deadline_claim",
        script: CLAIM_SCRIPT,
        keys: [deadlinesKey(this.keyPrefix)],
        args: [String(limit), String(this.visibilityTimeoutMs)],
      });
    } catch (error) {
      this.logger.warn(
        { event: "deadline_poll_failed", ...redisErrorLogFields(error) },
        "Deadline poll failed; it runs again next interval",
      );
      return;
    }
    const claimed = parseClaimReply(reply);
    if (!claimed) {
      this.logger.warn(
        { event: "deadline_poll_failed", reason: "invalid_reply" },
        "Deadline claim reply was invalid; the claimed deadlines fire after the visibility timeout",
      );
      return;
    }
    // Claimed members run even when stop() started meanwhile, so they aren't held back.
    for (const member of claimed) this.slots.run(() => this.runClaimed(handler, member));
  }

  private async runClaimed(handler: DeadlineHandler, claimed: ClaimedMember): Promise<void> {
    const decoded = decodeDeadlineMember(claimed.member);
    if (!decoded.ok || claimed.dueAt === undefined) {
      await this.dropMalformed(claimed.member, decoded);
      return;
    }
    const deadline: Deadline = { ...decoded.key, dueAt: claimed.dueAt };
    try {
      await callHandler(handler, deadline);
    } catch (error) {
      this.logger.warn(
        {
          event: "deadline_handler_failed",
          ...deadlineLogFields(deadline),
          retry_in_ms: this.visibilityTimeoutMs,
          err: error,
        },
        "Deadline handler failed; it fires again after the visibility timeout",
      );
      return;
    }
    await this.complete(deadline, claimed);
  }

  private async complete(deadline: Deadline, claimed: ClaimedMember): Promise<void> {
    try {
      await this.redis.runScript({
        operation: "deadline_complete",
        script: COMPLETE_SCRIPT,
        keys: this.keysFor(deadline.roomCode),
        args: [claimed.member, claimed.claimedScore],
        reply: completeReplySchema,
      });
    } catch (error) {
      this.logger.warn(
        {
          event: "deadline_complete_failed",
          ...deadlineLogFields(deadline),
          ...redisErrorLogFields(error),
        },
        "Deadline removal failed; it fires again after the visibility timeout",
      );
    }
  }

  private async dropMalformed(member: string, decoded: MemberDecodeResult): Promise<void> {
    // Never log the member: it can hold a room code in plain text.
    const fields = {
      reason: decoded.ok ? "invalid_score" : decoded.reason,
      member_bytes: Buffer.byteLength(member),
    };
    this.logger.warn(
      { event: "deadline_member_malformed", ...fields },
      "Malformed deadline dropped",
    );
    try {
      // A valid key may also be in its room index, so remove it from both.
      await (decoded.ok
        ? this.redis.runScript({
            operation: "deadline_drop",
            script: CANCEL_SCRIPT,
            keys: this.keysFor(decoded.key.roomCode),
            args: [member],
            reply: cancelReplySchema,
          })
        : this.redis.send("deadline_drop", ["ZREM", deadlinesKey(this.keyPrefix), member]));
    } catch (error) {
      this.logger.warn(
        { event: "deadline_drop_failed", ...fields, ...redisErrorLogFields(error) },
        "Malformed deadline removal failed; it is tried again after the visibility timeout",
      );
    }
  }

  private keysFor(roomCode: string): string[] {
    return [deadlinesKey(this.keyPrefix), roomDeadlinesKey(this.keyPrefix, roomCode)];
  }
}

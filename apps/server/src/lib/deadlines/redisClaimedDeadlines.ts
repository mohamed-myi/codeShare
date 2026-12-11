import type { Logger } from "pino";
import { redisErrorLogFields } from "../redis/clients.js";
import type { Deadline, DeadlineHandler } from "./deadline.js";
import {
  deadlineScriptKeys,
  deadlinesKey,
  decodeDeadlineMember,
  type MemberDecodeResult,
} from "./deadlineMember.js";
import { deadlineLogFields, type HandlerSlots, HandlerTimeoutError } from "./handlerSlots.js";
import {
  CANCEL_SCRIPT,
  type ClaimedMember,
  COMPLETE_SCRIPT,
  conditionalReplySchema,
  type DeadlineCommands,
  DROP_SCRIPT,
  doneReplySchema,
  RETRY_SCRIPT,
} from "./redisDeadlineScripts.js";
import {
  LogThrottle,
  logHandlerFailure,
  logHandlerTimedOut,
  type RetryPolicy,
  retryDelayMs,
} from "./retryPolicy.js";

export interface ClaimedDeadlinesOptions {
  redis: DeadlineCommands;
  slots: HandlerSlots;
  keyPrefix: string;
  logger: Logger;
  retry: RetryPolicy;
  repeatedLogIntervalMs: number;
}

interface HandlerError {
  deadline: Deadline;
  claimed: ClaimedMember;
  error: unknown;
}

/** Runs the handler for one claimed member, then removes, retries or keeps it. Never rejects. */
export class ClaimedDeadlines {
  private readonly options: ClaimedDeadlinesOptions;
  private readonly unknownKindLogs: LogThrottle;

  constructor(options: ClaimedDeadlinesOptions) {
    this.options = options;
    this.unknownKindLogs = new LogThrottle(options.repeatedLogIntervalMs);
  }

  async run(handler: DeadlineHandler, claimed: ClaimedMember): Promise<void> {
    const decoded = decodeDeadlineMember(claimed.member);
    if (!decoded.ok && decoded.reason === "unknown_kind") {
      // Left claimed, so it comes back for an instance that knows the kind.
      this.logUnknownKind(decoded.kind);
      return;
    }
    if (!decoded.ok || claimed.dueAt === undefined) {
      await this.drop(claimed.member, decoded);
      return;
    }
    const deadline: Deadline = { ...decoded.key, dueAt: claimed.dueAt };
    try {
      await this.options.slots.callHandler(handler, deadline);
    } catch (error) {
      await this.onHandlerError({ deadline, claimed, error });
      return;
    }
    await this.complete(deadline, claimed);
  }

  private async onHandlerError({ deadline, claimed, error }: HandlerError): Promise<void> {
    const { logger, retry } = this.options;
    const failure = { logger, deadline, attempts: claimed.claims };
    if (error instanceof HandlerTimeoutError) {
      // A hung handler comes back after the visibility timeout.
      logHandlerTimedOut(failure);
      return;
    }
    const retryInMs = retryDelayMs(retry, claimed.claims);
    logHandlerFailure({ ...failure, policy: retry, retryInMs, error });
    try {
      await this.options.redis.runScript({
        operation: "deadline_retry",
        script: RETRY_SCRIPT,
        keys: [deadlinesKey(this.options.keyPrefix)],
        args: [claimed.member, claimed.claimedScore, String(retryInMs)],
        reply: conditionalReplySchema,
      });
    } catch (retryError) {
      this.logRedisFailure("deadline_retry_failed", deadline, retryError);
    }
  }

  private async complete(deadline: Deadline, claimed: ClaimedMember): Promise<void> {
    try {
      await this.options.redis.runScript({
        operation: "deadline_complete",
        script: COMPLETE_SCRIPT,
        keys: deadlineScriptKeys(this.options.keyPrefix, deadline.roomCode),
        args: [claimed.member, claimed.claimedScore],
        reply: conditionalReplySchema,
      });
    } catch (error) {
      this.logRedisFailure("deadline_complete_failed", deadline, error);
    }
  }

  private async drop(member: string, decoded: MemberDecodeResult): Promise<void> {
    // Never log the member: it can hold a room code in plain text.
    const fields = {
      reason: decoded.ok ? "invalid_score" : decoded.reason,
      member_bytes: Buffer.byteLength(member),
    };
    this.options.logger.warn(
      { event: "deadline_member_malformed", ...fields },
      "Malformed deadline dropped",
    );
    const roomCode = decoded.ok ? decoded.key.roomCode : undefined;
    try {
      // A valid key can also be in its room set, so remove it there too.
      await this.options.redis.runScript({
        operation: "deadline_drop",
        script: roomCode === undefined ? DROP_SCRIPT : CANCEL_SCRIPT,
        keys: deadlineScriptKeys(this.options.keyPrefix, roomCode),
        args: [member],
        reply: doneReplySchema,
      });
    } catch (error) {
      this.options.logger.warn(
        { event: "deadline_drop_failed", ...fields, ...redisErrorLogFields(error) },
        "Malformed deadline removal failed; it is tried again after the visibility timeout",
      );
    }
  }

  private logUnknownKind(kind: string): void {
    const suppressed = this.unknownKindLogs.take();
    if (suppressed === undefined) return;
    this.options.logger.warn(
      { event: "deadline_kind_unknown", deadline_kind: kind, suppressed_logs: suppressed },
      "Deadline of a kind this version doesn't know; left for an instance that does",
    );
  }

  private logRedisFailure(event: string, deadline: Deadline, error: unknown): void {
    this.options.logger.warn(
      { event, ...deadlineLogFields(deadline), ...redisErrorLogFields(error) },
      "Deadline update failed; it fires again after the visibility timeout",
    );
  }
}

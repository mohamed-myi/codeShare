import { z } from "zod";
import { withDeadline } from "../redis/deadline.js";
import type { RedisCommandClient } from "../reliabilityStore.js";

/*
 * Keys: KEYS[1] is the sorted set of all deadlines (score = due time in Redis milliseconds).
 * KEYS[2], when present, is the set of one room's members. Every script that adds or
 * removes a member updates both, so the room set never outlives its deadlines.
 *
 * A claimed member's score is "claim end + 0.5". Scheduled scores are whole milliseconds,
 * so a re-schedule during the handler can never equal the claimed score.
 */

const REDIS_NOW_MS = `
local time = redis.call("TIME")
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
`;

/** ARGV: member, delay in ms. Returns the due score. */
export const SCHEDULE_SCRIPT = `${REDIS_NOW_MS}
local due = now + tonumber(ARGV[2])
redis.call("ZADD", KEYS[1], due, ARGV[1])
redis.call("SADD", KEYS[2], ARGV[1])
return due
`;

/** ARGV: member. */
export const CANCEL_SCRIPT = `
redis.call("ZREM", KEYS[1], ARGV[1])
redis.call("SREM", KEYS[2], ARGV[1])
return 1
`;

/** No ARGV. Returns how many deadlines were removed. */
export const CANCEL_ROOM_SCRIPT = `
local members = redis.call("SMEMBERS", KEYS[2])
for i = 1, #members do
  redis.call("ZREM", KEYS[1], members[i])
end
redis.call("DEL", KEYS[2])
return #members
`;

/**
 * KEYS[1] only. ARGV: limit, visibility timeout in ms.
 * Moves up to `limit` due members to "now + visibility + 0.5" so no other poller takes them.
 * Returns {claim end, member, old score, member, old score, ...}.
 */
export const CLAIM_SCRIPT = `${REDIS_NOW_MS}
local due = redis.call("ZRANGE", KEYS[1], "-inf", now, "BYSCORE", "LIMIT", 0, tonumber(ARGV[1]), "WITHSCORES")
local claim_end = now + tonumber(ARGV[2])
local reply = {claim_end}
for i = 1, #due, 2 do
  redis.call("ZADD", KEYS[1], "XX", claim_end + 0.5, due[i])
  reply[#reply + 1] = due[i]
  reply[#reply + 1] = due[i + 1]
end
return reply
`;

/**
 * ARGV: member, claimed score. Removes the member only while it still has the claimed
 * score, so a deadline re-scheduled or re-claimed during the handler stays.
 * Returns 1 when removed.
 */
export const COMPLETE_SCRIPT = `
local score = redis.call("ZSCORE", KEYS[1], ARGV[1])
if score and tonumber(score) == tonumber(ARGV[2]) then
  redis.call("ZREM", KEYS[1], ARGV[1])
  redis.call("SREM", KEYS[2], ARGV[1])
  return 1
end
return 0
`;

export const scheduleReplySchema = z.number().int();
export const cancelReplySchema = z.literal(1);
export const cancelRoomReplySchema = z.number().int().nonnegative();
export const completeReplySchema = z.union([z.literal(0), z.literal(1)]);
export const claimReplySchema = z.tuple([z.number().int()], z.string());
export const claimedScoreSchema = z.coerce.number().finite().nonnegative();

export interface ClaimedMember {
  member: string;
  /** The score before the claim; undefined when it isn't a valid number. */
  dueAt: number | undefined;
  /** Pass to COMPLETE_SCRIPT. */
  claimedScore: string;
}

/** Returns undefined when the reply doesn't have the claim script's shape. */
export function parseClaimReply(reply: unknown): ClaimedMember[] | undefined {
  const parsed = claimReplySchema.safeParse(reply);
  if (!parsed.success || parsed.data.length % 2 === 0) return undefined;
  const [claimEnd, ...rest] = parsed.data;
  const members: ClaimedMember[] = [];
  for (let index = 0; index < rest.length; index += 2) {
    const score = claimedScoreSchema.safeParse(rest[index + 1]);
    members.push({
      member: rest[index] ?? "",
      dueAt: score.success ? Math.floor(score.data) : undefined,
      claimedScore: `${claimEnd}.5`,
    });
  }
  return members;
}

export interface ScriptRequest {
  operation: string;
  script: string;
  /** Every key the script touches. */
  keys: string[];
  args: string[];
}

export interface ScriptCall<T> extends ScriptRequest {
  reply: z.ZodType<T>;
}

/** The only path to Redis for deadlines, so every command has a deadline. */
export class DeadlineCommands {
  private readonly client: RedisCommandClient;
  private readonly timeoutMs: number;

  constructor(options: { client: RedisCommandClient; commandTimeoutMs: number }) {
    this.client = options.client;
    this.timeoutMs = options.commandTimeoutMs;
  }

  send(operation: string, command: string[]): Promise<unknown> {
    return withDeadline(this.client.sendCommand(command), {
      operation,
      timeoutMs: this.timeoutMs,
    });
  }

  evalScript(request: ScriptRequest): Promise<unknown> {
    const { keys, args } = request;
    const command = ["EVAL", request.script, String(keys.length), ...keys, ...args];
    return this.send(request.operation, command);
  }

  /** Rejects when the reply doesn't match `call.reply`. */
  async runScript<T>(call: ScriptCall<T>): Promise<T> {
    const reply = call.reply.safeParse(await this.evalScript(call));
    if (!reply.success) throw new Error(`Unexpected Redis reply for ${call.operation}`);
    return reply.data;
  }
}

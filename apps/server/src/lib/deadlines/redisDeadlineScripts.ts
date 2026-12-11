import { z } from "zod";
import { withDeadline } from "../redis/deadline.js";
import type { RedisCommandClient } from "../reliabilityStore.js";

/*
 * Keys, in this order in every script:
 * KEYS[1] the sorted set of all deadlines, scored by due time in Redis milliseconds.
 * KEYS[2] the meta hash: "due:<member>" is the original due time, "tries:<member>" the claim count.
 * KEYS[3] the set of one room's members, when the script adds or removes a known member.
 * Every script that removes a member also removes its meta fields and room set entry.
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
redis.call("HSET", KEYS[2], "due:" .. ARGV[1], due)
redis.call("HDEL", KEYS[2], "tries:" .. ARGV[1])
redis.call("SADD", KEYS[3], ARGV[1])
return due
`;

/** ARGV: member. */
export const CANCEL_SCRIPT = `
redis.call("ZREM", KEYS[1], ARGV[1])
redis.call("HDEL", KEYS[2], "due:" .. ARGV[1], "tries:" .. ARGV[1])
redis.call("SREM", KEYS[3], ARGV[1])
return 1
`;

/** No ARGV. Returns how many deadlines were removed. */
export const CANCEL_ROOM_SCRIPT = `
local members = redis.call("SMEMBERS", KEYS[3])
for i = 1, #members do
  redis.call("ZREM", KEYS[1], members[i])
  redis.call("HDEL", KEYS[2], "due:" .. members[i], "tries:" .. members[i])
end
redis.call("DEL", KEYS[3])
return #members
`;

/** KEYS[1] and KEYS[2] only, for a member whose room can't be read. ARGV: member. */
export const DROP_SCRIPT = `
redis.call("ZREM", KEYS[1], ARGV[1])
redis.call("HDEL", KEYS[2], "due:" .. ARGV[1], "tries:" .. ARGV[1])
return 1
`;

/**
 * KEYS[1] and KEYS[2] only. ARGV: limit, visibility timeout in ms.
 * Moves up to `limit` due members to "now + visibility + 0.5" so no other poller takes them,
 * and counts the claim. Returns {claim end, member, original due, claims, ...}.
 */
export const CLAIM_SCRIPT = `${REDIS_NOW_MS}
local due = redis.call("ZRANGE", KEYS[1], "-inf", now, "BYSCORE", "LIMIT", 0, tonumber(ARGV[1]), "WITHSCORES")
local claim_end = now + tonumber(ARGV[2])
local reply = {claim_end}
for i = 1, #due, 2 do
  local member = due[i]
  redis.call("ZADD", KEYS[1], "XX", claim_end + 0.5, member)
  reply[#reply + 1] = member
  reply[#reply + 1] = redis.call("HGET", KEYS[2], "due:" .. member) or due[i + 1]
  reply[#reply + 1] = redis.call("HINCRBY", KEYS[2], "tries:" .. member, 1)
end
return reply
`;

/**
 * KEYS[1] only. ARGV: member, claimed score, delay in ms. Makes a failed member due again
 * after the delay, only while it still has the claimed score. Returns 1 when moved.
 */
export const RETRY_SCRIPT = `${REDIS_NOW_MS}
local score = redis.call("ZSCORE", KEYS[1], ARGV[1])
if score and tonumber(score) == tonumber(ARGV[2]) then
  redis.call("ZADD", KEYS[1], "XX", now + tonumber(ARGV[3]), ARGV[1])
  return 1
end
return 0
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
  redis.call("HDEL", KEYS[2], "due:" .. ARGV[1], "tries:" .. ARGV[1])
  redis.call("SREM", KEYS[3], ARGV[1])
  return 1
end
return 0
`;

export const scheduleReplySchema = z.number().int();
export const doneReplySchema = z.literal(1);
export const cancelRoomReplySchema = z.number().int().nonnegative();
export const conditionalReplySchema = z.union([z.literal(0), z.literal(1)]);
const claimReplySchema = z.tuple([z.number().int()], z.union([z.string(), z.number()]));
const claimedEntrySchema = z.tuple([z.string(), z.string(), z.number().int().positive()]);
const dueScoreSchema = z.coerce.number().finite().nonnegative();

export interface ClaimedMember {
  member: string;
  /** The original due time; undefined when it isn't a valid number. */
  dueAt: number | undefined;
  /** How many times the member was claimed, this claim included. */
  claims: number;
  /** Pass to COMPLETE_SCRIPT and RETRY_SCRIPT. */
  claimedScore: string;
}

/** Returns undefined when the reply doesn't have the claim script's shape. */
export function parseClaimReply(reply: unknown): ClaimedMember[] | undefined {
  const parsed = claimReplySchema.safeParse(reply);
  if (!parsed.success || (parsed.data.length - 1) % 3 !== 0) return undefined;
  const [claimEnd, ...rest] = parsed.data;
  const members: ClaimedMember[] = [];
  for (let index = 0; index < rest.length; index += 3) {
    const entry = claimedEntrySchema.safeParse(rest.slice(index, index + 3));
    if (!entry.success) return undefined;
    const [member, due, claims] = entry.data;
    const dueAt = dueScoreSchema.safeParse(due);
    members.push({
      member,
      dueAt: dueAt.success ? Math.floor(dueAt.data) : undefined,
      claims,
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

  evalScript(request: ScriptRequest): Promise<unknown> {
    const { keys, args } = request;
    const command = ["EVAL", request.script, String(keys.length), ...keys, ...args];
    return withDeadline(this.client.sendCommand(command), {
      operation: request.operation,
      timeoutMs: this.timeoutMs,
    });
  }

  /** Rejects when the reply doesn't match `call.reply`. */
  async runScript<T>(call: ScriptCall<T>): Promise<T> {
    const reply = call.reply.safeParse(await this.evalScript(call));
    if (!reply.success) throw new Error(`Unexpected Redis reply for ${call.operation}`);
    return reply.data;
  }
}

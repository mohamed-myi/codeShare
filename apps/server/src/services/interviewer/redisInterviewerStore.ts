import { z } from "zod";
import { withDeadline } from "../../lib/redis/deadline.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import { defineScript, type LuaScript, runScript } from "../../models/redisRoomStore/luaScript.js";
import {
  decodeInterviewerState,
  encodeInterviewerState,
  type StoredInterviewerState,
} from "./interviewerState.js";
import type { InterviewerStore } from "./interviewerStore.js";

export interface RedisInterviewerStoreOptions {
  /** Shared command client; its owner connects and closes it. */
  client: RedisCommandClient;
  commandTimeoutMs: number;
  keyPrefix: string;
  leaseTtlMs: number;
  /** Matches the room key's TTL; refreshed on save, lease renewal and room touch. */
  stateTtlMs: number;
}

// KEYS: lease, state. ARGV: token, lease TTL, state TTL.
const RENEW = defineScript(
  "interviewer_renew",
  `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("PEXPIRE", KEYS[1], ARGV[2])
redis.call("PEXPIRE", KEYS[2], ARGV[3])
return 1
`,
);

// KEYS: lease. ARGV: token.
const RELEASE = defineScript(
  "interviewer_release",
  `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call("DEL", KEYS[1])
`,
);

// KEYS: lease, state. ARGV: token, state JSON, state TTL.
const SAVE = defineScript(
  "interviewer_save",
  `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("SET", KEYS[2], ARGV[2], "PX", ARGV[3])
return 1
`,
);

// KEYS: lease, state. ARGV: token.
const END = defineScript(
  "interviewer_end",
  `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("DEL", KEYS[2], KEYS[1])
return 1
`,
);

const flagReplySchema = z.union([z.literal(0), z.literal(1)]);
const stringReplySchema = z.string().nullable();

export function interviewerStateKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}interviewer:${roomCode}`;
}

export function interviewerLeaseKey(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}interviewer-lease:${roomCode}`;
}

/** InterviewerStore on Redis. Session writes check the lease token in Lua. */
export function createRedisInterviewerStore(
  options: RedisInterviewerStoreOptions,
): InterviewerStore {
  const { client, commandTimeoutMs: timeoutMs, keyPrefix } = options;
  const leaseKey = (roomCode: string) => interviewerLeaseKey(keyPrefix, roomCode);
  const stateKey = (roomCode: string) => interviewerStateKey(keyPrefix, roomCode);
  const bothKeys = (roomCode: string) => [leaseKey(roomCode), stateKey(roomCode)];
  const command = (operation: string, args: string[]) =>
    withDeadline(client.sendCommand(args), { operation, timeoutMs });
  const script = async (definition: LuaScript, scriptKeys: string[], args: string[]) => {
    const reply = await runScript({
      client,
      script: definition,
      keys: scriptKeys,
      args,
      timeoutMs,
    });
    return flagReplySchema.parse(reply) === 1;
  };
  const leaseTtl = String(options.leaseTtlMs);
  const stateTtl = String(options.stateTtlMs);

  return {
    touchMany: async (codes) => {
      // Pipeline expiry updates. PEXPIRE ignores missing keys, including rooms without AI.
      await Promise.all(
        codes.map((code) => command("PEXPIRE", ["PEXPIRE", stateKey(code), stateTtl])),
      );
    },
    acquireLease: async (roomCode, token) => {
      const reply = await command("SET", ["SET", leaseKey(roomCode), token, "NX", "PX", leaseTtl]);
      return reply === "OK";
    },
    renewLease: (roomCode, token) => script(RENEW, bothKeys(roomCode), [token, leaseTtl, stateTtl]),
    holdsLease: async (roomCode, token) => {
      const reply = await command("GET", ["GET", leaseKey(roomCode)]);
      return stringReplySchema.parse(reply) === token;
    },
    releaseLease: async (roomCode, token) => {
      await script(RELEASE, [leaseKey(roomCode)], [token]);
    },
    load: async (roomCode) => {
      const raw = stringReplySchema.parse(await command("GET", ["GET", stateKey(roomCode)]));
      return raw === null ? null : decodeInterviewerState(raw);
    },
    save: (roomCode, token, state: StoredInterviewerState) =>
      script(SAVE, bothKeys(roomCode), [token, encodeInterviewerState(state), stateTtl]),
    end: (roomCode, token) => script(END, bothKeys(roomCode), [token]),
    destroy: async (roomCode) => {
      await command("DEL", ["DEL", ...bothKeys(roomCode)]);
    },
  };
}

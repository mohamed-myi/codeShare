import { defineScript } from "./luaScript.js";

// Every script gets the room key as KEYS[1]; all but READ also get the index as KEYS[2].
// The index is a sorted set of room codes scored by expiry time, so crashed writers can't leak it.

/** Reply: {type} for a missing or non-hash key, else {"hash", version, schema, data}. */
export const READ_ROOM = defineScript(
  "room_read",
  `
local kind = redis.call('TYPE', KEYS[1])['ok']
if kind ~= 'hash' then return {kind} end
local fields = redis.call('HMGET', KEYS[1], 'version', 'schema', 'data')
return {kind, fields[1], fields[2], fields[3]}
`,
);

/**
 * ARGV: code, version, schema, data, ttlMs, maxRooms, now, expiresAt.
 * Reply: 1 created, 0 code taken, -1 full.
 */
export const CREATE_ROOM = defineScript(
  "room_create",
  `
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[7])
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[6]) then return -1 end
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'version', ARGV[2], 'schema', ARGV[3], 'data', ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
redis.call('ZADD', KEYS[2], ARGV[8], ARGV[1])
redis.call('PEXPIRE', KEYS[2], ARGV[5])
return 1
`,
);

/**
 * ARGV: code, expectedVersion, nextVersion, schema, data, ttlMs, expiresAt.
 * Reply: 1 written, 0 version changed, -1 room gone, -2 stored schema newer than the writer's.
 * A gone room is never recreated, and a newer room is never downgraded.
 */
export const COMPARE_AND_SET_ROOM = defineScript(
  "room_compare_and_set",
  `
if redis.call('TYPE', KEYS[1])['ok'] ~= 'hash' then return -1 end
local current = redis.call('HMGET', KEYS[1], 'version', 'schema')
if not current[1] then return -1 end
if (tonumber(current[2]) or 0) > tonumber(ARGV[4]) then return -2 end
if current[1] ~= ARGV[2] then return 0 end
redis.call('HSET', KEYS[1], 'version', ARGV[3], 'schema', ARGV[4], 'data', ARGV[5])
redis.call('PEXPIRE', KEYS[1], ARGV[6])
redis.call('ZADD', KEYS[2], ARGV[7], ARGV[1])
redis.call('PEXPIRE', KEYS[2], ARGV[6])
return 1
`,
);

/** ARGV: code, expectedVersion. Reply: 1 deleted, 0 version changed, -1 room gone. */
export const DESTROY_ROOM_IF_VERSION = defineScript(
  "room_destroy_if",
  `
if redis.call('TYPE', KEYS[1])['ok'] ~= 'hash' then return -1 end
local current = redis.call('HGET', KEYS[1], 'version')
if not current then return -1 end
if current ~= ARGV[2] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1
`,
);

/** ARGV: code. Reply: number of room keys deleted. */
export const DESTROY_ROOM = defineScript(
  "room_destroy",
  `
local removed = redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return removed
`,
);

/** ARGV: code, ttlMs, expiresAt. Reply: 1 refreshed, 0 room gone. */
export const TOUCH_ROOM = defineScript(
  "room_touch",
  `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('ZADD', KEYS[2], ARGV[3], ARGV[1])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
return 1
`,
);

/**
 * Deletes a damaged value only if it is still the one that was read.
 * ARGV: code, type, version, schema, data ('' for a missing field). Reply: 1 deleted, 0 changed.
 */
export const DISCARD_ROOM = defineScript(
  "room_discard",
  `
local kind = redis.call('TYPE', KEYS[1])['ok']
if kind ~= ARGV[2] then return 0 end
if kind == 'hash' then
  local f = redis.call('HMGET', KEYS[1], 'version', 'schema', 'data')
  if (f[1] or '') ~= ARGV[3] or (f[2] or '') ~= ARGV[4] or (f[3] or '') ~= ARGV[5] then
    return 0
  end
end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1
`,
);

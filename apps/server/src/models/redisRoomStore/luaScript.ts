import { createHash } from "node:crypto";
import { withDeadline } from "../../lib/redis/deadline.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";

export interface LuaScript {
  /** Used as the operation name in deadline errors. */
  readonly name: string;
  readonly source: string;
  readonly sha: string;
}

export interface ScriptCall {
  client: RedisCommandClient;
  script: LuaScript;
  /** Every key the script touches. */
  keys: string[];
  args: string[];
  timeoutMs: number;
}

export function defineScript(name: string, source: string): LuaScript {
  return { name, source, sha: createHash("sha1").update(source).digest("hex") };
}

/** Runs a script by hash, sending the source only when Redis hasn't cached it. */
export function runScript(call: ScriptCall): Promise<unknown> {
  return withDeadline(evalWithFallback(call), {
    operation: call.script.name,
    timeoutMs: call.timeoutMs,
  });
}

async function evalWithFallback(call: ScriptCall): Promise<unknown> {
  const tail = [String(call.keys.length), ...call.keys, ...call.args];
  try {
    return await call.client.sendCommand(["EVALSHA", call.script.sha, ...tail]);
  } catch (error) {
    if (!isNoScriptError(error)) throw error;
    // EVAL also caches the script, so the next EVALSHA works.
    return call.client.sendCommand(["EVAL", call.script.source, ...tail]);
  }
}

function isNoScriptError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("NOSCRIPT");
}

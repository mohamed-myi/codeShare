import { afterEach, describe, expect, it, vi } from "vitest";
import { RedisDeadlineError } from "../../../lib/redis/deadline.js";
import { defineScript, runScript } from "../luaScript.js";

const script = defineScript("demo", "return redis.call('GET', KEYS[1])");
const noScript = new Error("NOSCRIPT No matching script. Please use EVAL.");

function fakeClient(reply: (command: string[]) => Promise<unknown>) {
  const commands: string[][] = [];
  return {
    commands,
    sendCommand: (command: string[]) => {
      commands.push(command);
      return reply(command);
    },
  };
}

describe("runScript", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends EVALSHA with the script hash, keys and arguments", async () => {
    const client = fakeClient(async () => "value");

    await expect(
      runScript({ client, script, keys: ["k1"], args: ["a1", "a2"], timeoutMs: 100 }),
    ).resolves.toBe("value");

    expect(script.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(client.commands).toEqual([["EVALSHA", script.sha, "1", "k1", "a1", "a2"]]);
  });

  it("falls back to EVAL when Redis doesn't have the script cached", async () => {
    const client = fakeClient(async (command) => {
      if (command[0] === "EVALSHA") throw noScript;
      return "from eval";
    });

    await expect(
      runScript({ client, script, keys: ["k1"], args: [], timeoutMs: 100 }),
    ).resolves.toBe("from eval");

    expect(client.commands[1]).toEqual(["EVAL", script.source, "1", "k1"]);
  });

  it("passes on other errors without sending EVAL", async () => {
    const failure = new Error("ERR Error running script");
    const client = fakeClient(async () => {
      throw failure;
    });

    await expect(runScript({ client, script, keys: [], args: [], timeoutMs: 100 })).rejects.toBe(
      failure,
    );
    expect(client.commands).toHaveLength(1);
  });

  it("puts EVALSHA and the EVAL fallback under one deadline", async () => {
    vi.useFakeTimers();
    const client = fakeClient((command) => {
      if (command[0] === "EVALSHA") return Promise.reject(noScript);
      return new Promise<never>(() => undefined);
    });

    const outcome = runScript({ client, script, keys: [], args: [], timeoutMs: 250 }).catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(250);

    expect(await outcome).toBeInstanceOf(RedisDeadlineError);
    expect(client.commands.map((command) => command[0])).toEqual(["EVALSHA", "EVAL"]);
  });
});

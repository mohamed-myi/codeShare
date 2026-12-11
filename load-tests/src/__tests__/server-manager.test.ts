import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const execFileSync = vi.hoisted(() => vi.fn());
const spawn = vi.hoisted(() => vi.fn());
const waitForHealthy = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const resolveDatabaseUrl = vi.hoisted(() => vi.fn().mockReturnValue("postgresql://codeshare/test"));

vi.mock("node:child_process", () => ({
  execFileSync,
  spawn,
}));

vi.mock("../lib/health-client.js", () => ({
  waitForHealthy,
}));

vi.mock("../lib/server-env.js", () => ({
  resolveDatabaseUrl,
}));

import { spawnServerProcesses } from "../lib/server-manager.js";

interface MockChildProcess {
  stdout: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

function createChildProcess(): MockChildProcess {
  const stdout = new EventEmitter();
  return {
    stdout,
    kill: vi.fn(),
    on: vi.fn(),
  };
}

describe("spawnServerProcesses", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("cleans e2e imports between migrate and seed during auto-start DB setup", async () => {
    spawn.mockImplementation(() => {
      const child = createChildProcess();
      if (spawn.mock.calls.length === 1) {
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from("e2e_stub_server_ready"));
        });
      }
      return child;
    });

    const processes = await spawnServerProcesses();

    expect(execFileSync).toHaveBeenCalledTimes(5);
    expect(execFileSync).toHaveBeenNthCalledWith(
      1,
      "pnpm",
      ["--filter", "@codeshare/shared", "build"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(
      2,
      "pnpm",
      ["--filter", "@codeshare/db", "build"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(3, "pnpm", ["db:migrate"], expect.any(Object));
    expect(execFileSync).toHaveBeenNthCalledWith(
      4,
      "pnpm",
      ["--filter", "@codeshare/db", "clean-e2e-imports"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(5, "pnpm", ["db:seed"], expect.any(Object));

    processes.kill();
  });

  it("starts 2 servers on 1 Redis with 1 key prefix and their own ports", async () => {
    const children: MockChildProcess[] = [];
    spawn.mockImplementation(() => {
      const child = createChildProcess();
      children.push(child);
      if (spawn.mock.calls.length === 1) {
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from("e2e_stub_server_ready"));
        });
      }
      return child;
    });

    const processes = await spawnServerProcesses({
      skipDbSetup: true,
      instances: 2,
      redisUrl: "redis://127.0.0.1:6379",
    });

    expect(processes.serverUrls).toEqual(["http://127.0.0.1:3099", "http://127.0.0.1:3100"]);
    expect(processes.serverUrl).toBe("http://127.0.0.1:3099");
    const serverEnvs = spawn.mock.calls
      .slice(1)
      .map((call) => (call[2] as { env: Record<string, string> }).env);
    expect(serverEnvs.map((env) => env.PORT)).toEqual(["3099", "3100"]);
    for (const env of serverEnvs) {
      expect(env.STATE_STORE).toBe("redis");
      expect(env.REDIS_URL).toBe("redis://127.0.0.1:6379");
    }
    expect(serverEnvs[0].REDIS_KEY_PREFIX).toMatch(/^codeshare-lt-[0-9a-f]{8}:$/);
    expect(serverEnvs[1].REDIS_KEY_PREFIX).toBe(serverEnvs[0].REDIS_KEY_PREFIX);
    expect(waitForHealthy).toHaveBeenCalledTimes(2);

    processes.kill();

    for (const child of children) {
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    }
  });

  it("refuses 2 instances without a Redis URL before starting anything", async () => {
    await expect(spawnServerProcesses({ skipDbSetup: true, instances: 2 })).rejects.toThrow(
      "2 instances need a Redis URL",
    );

    expect(spawn).not.toHaveBeenCalled();
  });
});

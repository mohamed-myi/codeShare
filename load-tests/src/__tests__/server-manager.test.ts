import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const execFileSync = vi.hoisted(() => vi.fn());
const spawn = vi.hoisted(() => vi.fn());
const waitForHealthy = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const resolveDatabaseUrl = vi.hoisted(() => vi.fn().mockReturnValue("postgresql://codeshare/test"));
const deleteKeyPrefix = vi.hoisted(() => vi.fn().mockResolvedValue(0));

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

vi.mock("../lib/redis-keys.js", () => ({
  deleteKeyPrefix,
}));

import { spawnServerProcesses } from "../lib/server-manager.js";

interface MockChildProcess extends EventEmitter {
  stdout: EventEmitter;
  exitCode: number | null;
  kill: ReturnType<typeof vi.fn>;
}

/** A child process that exits when it is signalled. */
function createChildProcess(): MockChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      return true;
    }),
  });
  return child;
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

    await processes.kill();

    for (const child of children) {
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    }
  });

  it("deletes the run's key prefix after both servers exit", async () => {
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
    const prefix = (spawn.mock.calls[1][2] as { env: Record<string, string> }).env.REDIS_KEY_PREFIX;
    const servers = children.slice(1);
    // Shutdown still writes keys, so the servers exit only when the test says.
    for (const server of servers) server.kill.mockReturnValue(true);

    const killing = processes.kill();
    await new Promise((resolve) => setImmediate(resolve));
    expect(deleteKeyPrefix).not.toHaveBeenCalled();
    for (const server of servers) server.emit("exit", 0, null);
    await killing;

    expect(deleteKeyPrefix).toHaveBeenCalledExactlyOnceWith("redis://127.0.0.1:6379", prefix);
  });

  it("deletes no keys with 1 instance", async () => {
    spawn.mockImplementation(() => {
      const child = createChildProcess();
      if (spawn.mock.calls.length === 1) {
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from("e2e_stub_server_ready"));
        });
      }
      return child;
    });
    const processes = await spawnServerProcesses({ skipDbSetup: true });

    await processes.kill();

    expect(deleteKeyPrefix).not.toHaveBeenCalled();
  });

  it("refuses 2 instances without a Redis URL before starting anything", async () => {
    await expect(spawnServerProcesses({ skipDbSetup: true, instances: 2 })).rejects.toThrow(
      "2 instances need a Redis URL",
    );

    expect(spawn).not.toHaveBeenCalled();
  });
});

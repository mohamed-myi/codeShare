import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { waitForHealthy } from "./health-client.js";
import { deleteKeyPrefix } from "./redis-keys.js";
import { resolveDatabaseUrl } from "./server-env.js";

interface ServerProcesses {
  servers: ChildProcess[];
  stub: ChildProcess;
  /** The first instance. */
  serverUrl: string;
  serverUrls: string[];
  stubUrl: string;
  /** Stops every process. With 2 instances, then deletes the run's Redis keys. */
  kill(): Promise<void>;
}

// Longer than the server's 8s shutdown budget.
const SHUTDOWN_WAIT_MS = 10_000;

export type InstanceCount = 1 | 2;

interface SpawnOptions {
  /** The first instance's port. Instance n listens on serverPort + n. */
  serverPort?: number;
  stubPort?: number;
  rateLimitOverrides?: Record<string, string>;
  exposeGC?: boolean;
  skipDbSetup?: boolean;
  /** 2 starts 2 servers that share 1 Redis. Default 1. */
  instances?: InstanceCount;
  /** Required with 2 instances. */
  redisUrl?: string;
}

function buildServerEnv(opts: SpawnOptions, repoRoot: string): Record<string, string> {
  const port = String(opts.serverPort ?? 3099);
  const stubPort = String(opts.stubPort ?? 4199);
  const stubUrl = `http://127.0.0.1:${stubPort}`;

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PORT: port,
    NODE_ENV: "test",
    DATABASE_URL: resolveDatabaseUrl(repoRoot),
    JUDGE0_API_URL: `${stubUrl}/judge0`,
    JUDGE0_API_KEY: "load-test-stub-key",
    JUDGE0_DAILY_LIMIT: "10000",
    GROQ_API_KEY: "",
    GROQ_MODEL: "llama-3.3-70b-versatile",
    GROQ_API_URL: `${stubUrl}/openai/v1/chat/completions`,
    CORS_ORIGIN: "http://localhost:5173",
    ALLOWED_ORIGINS: "http://localhost:5173",
    LOG_LEVEL: "warn",
    ROOM_GRACE_PERIOD_MS: "5000",
    ENABLE_PROBLEM_IMPORT: "true",
    LEETCODE_GRAPHQL_URL: `${stubUrl}/graphql`,
    RATE_LIMIT_ROOM_CREATE: "10000",
    RATE_LIMIT_WS_CONNECT: "10000",
    RATE_LIMIT_JOIN: "10000",
    RATE_LIMIT_IMPORT: "10000",
    E2E_STUB_PORT: stubPort,
  };

  if (opts.rateLimitOverrides) {
    Object.assign(env, opts.rateLimitOverrides);
  }

  return env;
}

/** Points every instance at 1 Redis under 1 fresh key prefix. Empty for 1 instance. */
function sharedStateEnv(opts: SpawnOptions): Record<string, string> {
  if ((opts.instances ?? 1) === 1) {
    return {};
  }
  if (!opts.redisUrl) {
    throw new Error("2 instances need a Redis URL: pass --redis-url or set REDIS_URL.");
  }
  return {
    STATE_STORE: "redis",
    REDIS_URL: opts.redisUrl,
    REDIS_KEY_PREFIX: `codeshare-lt-${randomUUID().slice(0, 8)}:`,
  };
}

function buildProcessEnv(opts: SpawnOptions, repoRoot: string): Record<string, string> {
  return buildServerEnv(opts, repoRoot);
}

function ensureDatabase(repoRoot: string, opts: SpawnOptions): void {
  const env = buildProcessEnv(opts, repoRoot);
  const commands = [
    ["pnpm", "--filter", "@codeshare/shared", "build"],
    ["pnpm", "--filter", "@codeshare/db", "build"],
    ["pnpm", "db:migrate"],
    ["pnpm", "--filter", "@codeshare/db", "clean-e2e-imports"],
    ["pnpm", "db:seed"],
  ] as const;

  for (const [command, ...args] of commands) {
    try {
      execFileSync(command, args, {
        cwd: repoRoot,
        env,
        stdio: "pipe",
      });
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }

      const stdout =
        "stdout" in error && Buffer.isBuffer(error.stdout) ? error.stdout.toString().trim() : "";
      const stderr =
        "stderr" in error && Buffer.isBuffer(error.stderr) ? error.stderr.toString().trim() : "";
      const output = stderr || stdout;
      throw new Error(
        output.length > 0
          ? `Failed to run '${[command, ...args].join(" ")}': ${output}`
          : `Failed to run '${[command, ...args].join(" ")}'.`,
      );
    }
  }
}

async function startStub(repoRoot: string, stubPort: number): Promise<ChildProcess> {
  const stubPath = resolve(repoRoot, "e2e/support/stub-server.mjs");
  const stub = spawn("node", [stubPath], {
    env: { ...process.env, E2E_STUB_PORT: String(stubPort) },
    stdio: "pipe",
    cwd: repoRoot,
  });

  await new Promise<void>((res, rej) => {
    const timeout = setTimeout(() => rej(new Error("Stub server start timed out")), 10_000);
    stub.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("e2e_stub_server_ready")) {
        clearTimeout(timeout);
        res();
      }
    });
    stub.on("error", (err) => {
      clearTimeout(timeout);
      rej(err);
    });
  });
  return stub;
}

export async function spawnServerProcesses(opts: SpawnOptions = {}): Promise<ServerProcesses> {
  const serverPort = opts.serverPort ?? 3099;
  const stubPort = opts.stubPort ?? 4199;
  const stubUrl = `http://127.0.0.1:${stubPort}`;
  const ports = Array.from({ length: opts.instances ?? 1 }, (_, index) => serverPort + index);
  const serverUrls = ports.map((port) => `http://127.0.0.1:${port}`);
  // Checked first, so a missing Redis URL leaves nothing running.
  const sharedState = sharedStateEnv(opts);

  const repoRoot = resolve(import.meta.dirname, "../../..");

  if (!opts.skipDbSetup) {
    ensureDatabase(repoRoot, { ...opts, serverPort, stubPort });
  }

  const stub = await startStub(repoRoot, stubPort);
  const serverEntry = resolve(repoRoot, "apps/server/dist/index.js");
  const nodeArgs = opts.exposeGC ? ["--expose-gc", serverEntry] : [serverEntry];
  const servers = ports.map((port) =>
    spawn("node", nodeArgs, {
      env: { ...buildServerEnv({ ...opts, serverPort: port, stubPort }, repoRoot), ...sharedState },
      stdio: "pipe",
      cwd: repoRoot,
    }),
  );
  const kill = async () => {
    for (const server of servers) server.kill("SIGTERM");
    stub.kill("SIGTERM");
    const prefix = sharedState.REDIS_KEY_PREFIX;
    if (!prefix || !opts.redisUrl) return;
    // Shutdown still writes keys, and deadline keys have no TTL.
    await Promise.all(servers.map((server) => waitForExit(server, SHUTDOWN_WAIT_MS)));
    await deleteKeyPrefix(opts.redisUrl, prefix);
  };

  try {
    for (const url of serverUrls) await waitForHealthy(url, 30_000);
  } catch (err) {
    await kill();
    throw new Error(`Server failed to start: ${String(err)}`);
  }

  return { servers, stub, serverUrl: serverUrls[0], serverUrls, stubUrl, kill };
}

/** Resolves when the process exits, or after the timeout. */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(done, timeoutMs);
    timer.unref();
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
}

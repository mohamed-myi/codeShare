// @ts-check
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnvironment } from "./benchmark-env.mjs";
import { runCommand } from "./benchmark-process.mjs";
import { allocatePorts, removeContainer, startDatabase, startRedis } from "./lib/containers.mjs";
import { connectRedisProbe } from "./lib/redis-probe.mjs";
import { isOk, spawnManaged, startServer, stopProcess } from "./lib/server-process.mjs";
import { waitUntil } from "./lib/wait.mjs";

/**
 * @typedef {import("./lib/server-process.mjs").ManagedProcess} ManagedProcess
 * @typedef {import("./lib/redis-probe.mjs").RedisProbe} RedisProbe
 * @typedef {{
 *   containers: string[],
 *   processes: ManagedProcess[],
 *   servers: ManagedProcess[],
 *   clients: {close: () => void}[],
 *   redis?: RedisProbe,
 *   keyPrefix: string,
 * }} Resources
 * @typedef {{name: string, env: NodeJS.ProcessEnv, signal: AbortSignal, startupTimeoutMs: number, logDir: string}} RunOptions
 */

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const ORIGIN = "http://localhost:5173";
export const TIMING = {
  gracePeriodMs: 8_000,
  hintConsentMs: 2_000,
  hintCooldownMs: 500,
  sweepIntervalMs: 1_000,
};

/**
 * Settings shared by every server process. Only PORT differs, and each picks its own instance id.
 * @param {{base: NodeJS.ProcessEnv, databaseUrl: string, redisUrl: string, keyPrefix: string, stubUrl: string}} options
 */
export function buildServerEnv({ base, databaseUrl, redisUrl, keyPrefix, stubUrl }) {
  return {
    ...base,
    NODE_ENV: "test",
    LOG_LEVEL: "info",
    DATABASE_URL: databaseUrl,
    STATE_STORE: "redis",
    REDIS_URL: redisUrl,
    REDIS_KEY_PREFIX: keyPrefix,
    JUDGE0_API_URL: `${stubUrl}/judge0`,
    JUDGE0_API_KEY: "multi-instance-stub",
    JUDGE0_DAILY_LIMIT: "100",
    GROQ_API_KEY: "multi-instance-stub",
    GROQ_API_URL: `${stubUrl}/openai/v1/chat/completions`,
    LEETCODE_GRAPHQL_URL: `${stubUrl}/graphql`,
    ENABLE_LLM_HINT_FALLBACK: "true",
    ENABLE_PRIVATE_ACCESS: "false",
    CORS_ORIGIN: ORIGIN,
    ALLOWED_ORIGINS: ORIGIN,
    // Reconnect retries count against limits shared in Redis.
    RATE_LIMIT_ROOM_CREATE: "1000",
    RATE_LIMIT_WS_CONNECT: "1000",
    RATE_LIMIT_JOIN: "1000",
    ROOM_GRACE_PERIOD_MS: String(TIMING.gracePeriodMs),
    ROOM_HINT_CONSENT_MS: String(TIMING.hintConsentMs),
    ROOM_HINT_COOLDOWN_MS: String(TIMING.hintCooldownMs),
    ROOM_SWEEP_INTERVAL_MS: String(TIMING.sweepIntervalMs),
  };
}

/** @param {string} runId */
export function keyPrefixFor(runId) {
  return `codeshare-mi-${runId}:`;
}

/**
 * Builds the server and its packages, then migrates and seeds the database.
 * @param {{env: NodeJS.ProcessEnv, databaseUrl: string, signal: AbortSignal}} options
 */
async function prepare({ env, databaseUrl, signal }) {
  const withDatabase = { ...env, DATABASE_URL: databaseUrl };
  const commands = [
    { args: ["--filter", "@codeshare/shared", "build"], env },
    { args: ["--filter", "@codeshare/db", "build"], env },
    { args: ["--filter", "@codeshare/server", "build"], env },
    { args: ["--filter", "@codeshare/db", "migrate"], env: withDatabase },
    { args: ["--filter", "@codeshare/db", "seed"], env: withDatabase },
  ];
  for (const command of commands) {
    const result = await runCommand({
      command: "pnpm",
      ...command,
      signal,
      timeoutMs: 15 * 60_000,
    });
    if (result.code !== 0) throw new Error(`pnpm ${command.args.join(" ")} exited ${result.code}`);
  }
}

/**
 * Uses TEST_REDIS_URL when set, as in CI, or starts a disposable Redis.
 * @param {RunOptions} options
 * @param {Resources} resources
 */
async function resolveRedisUrl(options, resources) {
  const shared = process.env.TEST_REDIS_URL?.trim();
  if (shared) return shared;
  const name = `${options.name}-redis`;
  resources.containers.push(name);
  return `redis://127.0.0.1:${await startRedis({ ...options, name })}`;
}

/**
 * @param {RunOptions} options
 * @param {number} port
 */
async function startStub({ env, logDir, signal }, port) {
  const stub = spawnManaged({
    name: "stub",
    command: process.execPath,
    args: [path.join(repoRoot, "e2e/support/stub-server.mjs")],
    env: { ...env, E2E_STUB_PORT: String(port) },
    cwd: repoRoot,
    logDir,
  });
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(() => isOk(`${url}/health`), {
      timeoutMs: 15_000,
      what: "the provider stub",
      signal,
    });
  } catch (error) {
    await stopProcess(stub, { graceMs: 2_000 });
    throw error;
  }
  return { stub, url };
}

/**
 * @param {RunOptions} options
 * @param {Resources} resources Filled as each one starts, so cleanup finds it after a failure.
 */
async function startServices(options, resources) {
  const { env, signal, logDir } = options;
  const databaseName = `${options.name}-postgres`;
  resources.containers.push(databaseName);
  const databasePort = await startDatabase({ ...options, name: databaseName });
  const databaseUrl = `postgresql://codeshare@127.0.0.1:${databasePort}/codeshare_e2e`;
  await prepare({ env, databaseUrl, signal });
  const redisUrl = await resolveRedisUrl(options, resources);
  resources.redis = await connectRedisProbe(redisUrl);
  const [stubPort, port1, port2] = await allocatePorts(3);
  const { stub, url: stubUrl } = await startStub(options, stubPort);
  resources.processes.push(stub);
  const keyPrefix = resources.keyPrefix;
  const serverEnv = buildServerEnv({ base: env, databaseUrl, redisUrl, keyPrefix, stubUrl });
  /** @param {string} name @param {number} port */
  const start = async (name, port) => {
    const server = await startServer({ name, port, env: serverEnv, repoRoot, logDir, signal });
    resources.processes.push(server);
    resources.servers.push(server);
    return server;
  };
  return {
    start,
    stubUrl,
    initial: { p1: await start("p1", port1), p2: await start("p2", port2) },
  };
}

/**
 * @param {RunOptions} options
 * @param {Resources} resources
 */
async function startAndRun(options, resources) {
  const { signal } = options;
  const { start, stubUrl, initial } = await startServices(options, resources);
  // Loaded after the build: they import the shared package's dist.
  const { runScenario } = await import("./lib/multi-instance-scenario.mjs");
  const { RoomClient } = await import("./lib/room-client.mjs");
  await runScenario(
    {
      signal,
      origin: ORIGIN,
      servers: initial,
      startServer: start,
      redis: /** @type {RedisProbe} */ (resources.redis),
      keyPrefix: resources.keyPrefix,
      timing: TIMING,
      client: (name, roomCode) => {
        const client = new RoomClient({ name, roomCode, origin: ORIGIN, signal });
        resources.clients.push(client);
        return client;
      },
      report: (line) => console.log(line),
    },
    { processes: resources.servers, stubUrl },
  );
}

/**
 * Stops everything the run started. Returns the exit code, failed if cleanup failed.
 * @param {Resources} resources
 * @param {NodeJS.ProcessEnv} env
 * @param {number} code
 */
async function releaseResources(resources, env, code) {
  for (const client of resources.clients) client.close();
  for (const managed of [...resources.processes].reverse()) await stopProcess(managed);
  if (resources.redis) {
    await resources.redis.deletePrefix(resources.keyPrefix).catch(() => undefined);
    await resources.redis.close();
  }
  let result = code;
  for (const container of resources.containers) {
    if (!(await removeContainer({ name: container, env }))) {
      console.error(`Container cleanup failed: docker rm -f --volumes ${container}`);
      if (result === 0) result = 1;
    }
  }
  return result;
}

/** @param {{startupTimeoutMs?: number, outputDir?: string}} [options] */
export async function runMultiInstance({
  startupTimeoutMs = 60_000,
  outputDir = path.join(repoRoot, "test-results"),
} = {}) {
  const runId = randomUUID().slice(0, 8);
  const name = `codeshare-multi-${runId}`;
  const logDir = path.join(outputDir, name);
  const env = cleanEnvironment(process.env);
  const controller = new AbortController();
  let interrupted = 0;
  const interrupt = () => {
    interrupted = 130;
    controller.abort();
  };
  const terminate = () => {
    interrupted = 143;
    controller.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  /** @type {Resources} */
  const resources = {
    containers: [],
    processes: [],
    servers: [],
    clients: [],
    keyPrefix: keyPrefixFor(runId),
  };
  const startedAt = Date.now();
  let code = 1;
  try {
    await mkdir(logDir, { recursive: true });
    console.log(`Multi-instance run: ${name}`);
    await startAndRun(
      { name, env, signal: controller.signal, startupTimeoutMs, logDir },
      resources,
    );
    code = 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(`Process logs: ${logDir}`);
  } finally {
    code = await releaseResources(resources, env, code);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`Multi-instance run ${code === 0 ? "passed" : "failed"} in ${seconds} s`);
  return interrupted || code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await runMultiInstance();
}

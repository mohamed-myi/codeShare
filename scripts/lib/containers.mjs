// @ts-check
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { runCommand } from "../benchmark-process.mjs";

const postgresImage =
  "postgres:17-alpine@sha256:f02121de6f74d30d8a94cd1d9584125e2178d7e6c377d8130112d4e52d867995";
const redisImage =
  "redis:8-alpine@sha256:7c001f908c1ff6b7cb87fabf75dce17abea4de0f4a4a1e26d94a43a7c2a4ddb2";

/**
 * @typedef {{name: string, env: NodeJS.ProcessEnv, signal: AbortSignal, startupTimeoutMs: number}} ContainerOptions
 */

/** @param {number} count */
export async function allocatePorts(count = 3) {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    return await Promise.all(
      servers.map(
        (server) =>
          /** @type {Promise<number>} */ (
            new Promise((resolve, reject) => {
              server.once("error", reject);
              server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (!address || typeof address === "string")
                  return reject(new Error("No TCP port assigned"));
                resolve(address.port);
              });
            })
          ),
      ),
    );
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  }
}

/** @param {ContainerOptions} options */
export async function startDatabase({ name, env, signal, startupTimeoutMs }) {
  const started = await runCommand({
    command: "docker",
    args: [
      "run",
      "--detach",
      "--rm",
      "--name",
      name,
      "--label",
      "codeshare.benchmark=true",
      "--publish",
      "127.0.0.1::5432",
      "--tmpfs",
      "/var/lib/postgresql/data",
      "--env",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "--env",
      "POSTGRES_USER=codeshare",
      "--env",
      "POSTGRES_DB=codeshare_e2e",
      postgresImage,
    ],
    env,
    signal,
    capture: true,
  });
  if (started.code !== 0)
    throw new Error("Could not start disposable PostgreSQL; check Docker and image availability");
  const readyArgs = ["pg_isready", "-h", "127.0.0.1", "-U", "codeshare", "-d", "codeshare_e2e"];
  if (await waitForReady({ name, env, signal, startupTimeoutMs }, readyArgs)) {
    return publishedPort({ name, env, signal }, "5432/tcp", "database");
  }
  throw new Error("Disposable PostgreSQL did not become ready before the deadline");
}

/** @param {ContainerOptions} options */
export async function startRedis({ name, env, signal, startupTimeoutMs }) {
  const started = await runCommand({
    command: "docker",
    args: [
      "run",
      "--detach",
      "--rm",
      "--name",
      name,
      "--label",
      "codeshare.benchmark=true",
      "--publish",
      "127.0.0.1::6379",
      redisImage,
    ],
    env,
    signal,
    capture: true,
  });
  if (started.code !== 0)
    throw new Error("Could not start disposable Redis; check Docker and image availability");
  if (await waitForReady({ name, env, signal, startupTimeoutMs }, ["redis-cli", "ping"])) {
    return publishedPort({ name, env, signal }, "6379/tcp", "Redis");
  }
  throw new Error("Disposable Redis did not become ready before the deadline");
}

/**
 * Removes a container and its volumes. Returns false when Docker reports a failure.
 * @param {{name: string, env: NodeJS.ProcessEnv}} options
 */
export async function removeContainer({ name, env }) {
  const cleanup = await runCommand({
    command: "docker",
    args: ["rm", "-f", "--volumes", name],
    env,
    capture: true,
    timeoutMs: 30_000,
  });
  return cleanup.code === 0;
}

/**
 * @param {ContainerOptions} options
 * @param {string[]} readyArgs
 */
async function waitForReady({ name, env, signal, startupTimeoutMs }, readyArgs) {
  const deadline = Date.now() + startupTimeoutMs;
  while (!signal.aborted && Date.now() < deadline) {
    const ready = await runCommand({
      command: "docker",
      args: ["exec", name, ...readyArgs],
      env,
      signal,
      capture: true,
      timeoutMs: 5_000,
    });
    if (ready.code === 0) return true;
    await delay(100, undefined, { signal });
  }
  return false;
}

/**
 * @param {{name: string, env: NodeJS.ProcessEnv, signal: AbortSignal}} options
 * @param {string} containerPort
 * @param {string} label
 */
async function publishedPort({ name, env, signal }, containerPort, label) {
  const port = await runCommand({
    command: "docker",
    args: ["port", name, containerPort],
    env,
    signal,
    capture: true,
  });
  const match = /^127\.0\.0\.1:(\d+)$/.exec(port.stdout);
  if (port.code !== 0 || !match)
    throw new Error(`Docker did not publish an isolated loopback ${label} port`);
  return Number(match[1]);
}

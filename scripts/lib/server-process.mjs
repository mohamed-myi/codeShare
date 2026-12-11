// @ts-check
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { waitUntil } from "./wait.mjs";

/**
 * @typedef {{code: number | null, signal: NodeJS.Signals | null, atMs: number}} ExitInfo
 * @typedef {{
 *   name: string,
 *   pid: number,
 *   logPath: string,
 *   lines: string[],
 *   exited: Promise<ExitInfo>,
 *   exit: ExitInfo | undefined,
 * }} ManagedProcess
 * @typedef {ManagedProcess & {url: string, port: number, instanceId: string}} ServerProcess
 */

/**
 * Starts a detached child whose output goes to a log file and to `lines`.
 * @param {{name: string, command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, logDir: string}} options
 * @returns {ManagedProcess}
 */
export function spawnManaged({ name, command, args, env, cwd, logDir }) {
  const logPath = path.join(logDir, `${name}.log`);
  const log = createWriteStream(logPath);
  const child = spawn(command, args, {
    env,
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error(`Could not start ${name}`);
  /** @type {string[]} */
  const lines = [];
  /** @param {import("node:stream").Readable | null} stream */
  const collect = (stream) => {
    let partial = "";
    stream?.on("data", (chunk) => {
      log.write(chunk);
      const parts = (partial + chunk.toString()).split("\n");
      partial = parts.pop() ?? "";
      lines.push(...parts.filter(Boolean));
    });
    stream?.on("end", () => {
      if (partial) lines.push(partial);
    });
  };
  collect(child.stdout);
  collect(child.stderr);
  /** @type {ManagedProcess} */
  const managed = {
    name,
    pid: child.pid,
    logPath,
    lines,
    exit: undefined,
    exited: new Promise((resolve) => {
      child.on("close", (code, signal) => {
        log.end();
        managed.exit = { code, signal, atMs: Date.now() };
        resolve(managed.exit);
      });
    }),
  };
  return managed;
}

/**
 * Sends a signal to the process only, not its group, so the server handles it itself.
 * @param {ManagedProcess} managed
 * @param {NodeJS.Signals} signal
 */
export function signalProcess(managed, signal) {
  if (managed.exit) return;
  try {
    process.kill(managed.pid, signal);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH") throw error;
  }
}

/**
 * Stops the process group: the signal first, then SIGKILL after the grace period.
 * @param {ManagedProcess} managed
 * @param {{signal?: NodeJS.Signals, graceMs?: number}} [options]
 */
export async function stopProcess(managed, { signal = "SIGTERM", graceMs = 12_000 } = {}) {
  if (managed.exit) return managed.exit;
  killGroup(managed, signal);
  // Unref, so a timer that lost the race does not keep the runner alive.
  const timer = delay(graceMs, undefined, { ref: false }).then(() => undefined);
  const stopped = await Promise.race([managed.exited, timer]);
  if (stopped) return stopped;
  killGroup(managed, "SIGKILL");
  return managed.exited;
}

/**
 * @param {ManagedProcess} managed
 * @param {NodeJS.Signals} signal
 */
function killGroup(managed, signal) {
  try {
    process.kill(-managed.pid, signal);
  } catch (error) {
    // macOS answers EPERM for a group that holds only exited processes.
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

/**
 * Parsed JSON log entries with the given event name.
 * @param {ManagedProcess} managed
 * @param {string} event
 * @returns {Record<string, unknown>[]}
 */
export function logEvents(managed, event) {
  return managed.lines.flatMap((line) => {
    const entry = parseLogLine(line);
    return entry && entry.event === event ? [entry] : [];
  });
}

/**
 * @param {string} line
 * @returns {Record<string, unknown> | null}
 */
export function parseLogLine(line) {
  if (!line.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Starts the built server and waits until it reports ready.
 * @param {{name: string, port: number, env: NodeJS.ProcessEnv, repoRoot: string, logDir: string, signal: AbortSignal}} options
 * @returns {Promise<ServerProcess>}
 */
export async function startServer({ name, port, env, repoRoot, logDir, signal }) {
  const managed = spawnManaged({
    name,
    command: process.execPath,
    args: [path.join(repoRoot, "apps/server/dist/index.js")],
    env: { ...env, PORT: String(port) },
    cwd: repoRoot,
    logDir,
  });
  const url = `http://127.0.0.1:${port}`;
  try {
    // Ready and its instance id logged: stdout can arrive after /api/ready answers.
    const instanceId = await waitUntil(
      async () => {
        if (managed.exit) throw new Error(`${name} exited during startup; see ${managed.logPath}`);
        const id = logEvents(managed, "server_listening")[0]?.instance_id;
        return typeof id === "string" && (await isOk(`${url}/api/ready`)) ? id : null;
      },
      {
        timeoutMs: 30_000,
        what: `${name} to report ready with its instance id`,
        signal,
        intervalMs: 100,
      },
    );
    // Same object, so `exit` keeps updating.
    return Object.assign(managed, { url, port, instanceId });
  } catch (error) {
    await stopProcess(managed, { graceMs: 2_000 });
    throw error;
  }
}

/** @param {string} url */
export async function isOk(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return response.ok;
  } catch {
    return false;
  }
}

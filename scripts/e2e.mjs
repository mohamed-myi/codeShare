// @ts-check
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnvironment, createTestEnvironment } from "./benchmark-env.mjs";
import { runCommand } from "./benchmark-process.mjs";
import { allocatePorts, removeContainer, startDatabase } from "./lib/containers.mjs";

/** @param {{env: NodeJS.ProcessEnv, signal: AbortSignal, args: string[], playwrightCli: string}} options */
async function runTests({ env, signal, args, playwrightCli }) {
  const commands = [
    ["--filter", "@codeshare/shared", "build"],
    ["--filter", "@codeshare/db", "build"],
    ["--filter", "@codeshare/db", "migrate"],
    ["--filter", "@codeshare/db", "seed"],
  ];
  for (const command of commands) {
    const result = await runCommand({
      command: "pnpm",
      args: command,
      env,
      signal,
      timeoutMs: 15 * 60_000,
    });
    if (result.code !== 0) return result.code;
  }
  // pnpm forwards SIGTERM on exit, which interrupts Playwright's SIGINT teardown.
  const result = await runCommand({
    command: process.execPath,
    args: [
      playwrightCli,
      "test",
      "--config",
      "e2e/playwright.config.ts",
      ...(env.PLAYWRIGHT_LIVE === "1" ? ["--grep", "@live"] : ["--grep-invert", "@live"]),
      ...args,
    ],
    env,
    signal,
    timeoutMs: 15 * 60_000,
    stopSignal: "SIGINT",
    gracePeriodMs: 70_000,
  });
  return result.code;
}

/** @param {{startupTimeoutMs?: number, args?: string[], playwrightCli?: string}} options */
export async function runE2e({
  startupTimeoutMs = 60_000,
  args = [],
  playwrightCli = fileURLToPath(import.meta.resolve("@playwright/test/cli")),
} = {}) {
  const name = `codeshare-e2e-${randomUUID()}`;
  const envDir = await mkdtemp(path.join(os.tmpdir(), "codeshare-e2e-"));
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
  let code = 1;
  try {
    const databasePort = await startDatabase({
      name,
      env,
      signal: controller.signal,
      startupTimeoutMs,
    });
    const ports = await allocatePorts();
    const testEnv = {
      ...env,
      ...createTestEnvironment({ ports, databasePort, envDir }),
      E2E_OUTPUT_DIR: path.resolve("test-results", name),
      NODE_ENV: "test",
      PLAYWRIGHT_LIVE: args.includes("--live") ? "1" : "",
    };
    console.log(`Isolated browser run: ${name}`);
    code = await runTests({
      env: testEnv,
      signal: controller.signal,
      args: args.filter((arg) => arg !== "--live"),
      playwrightCli,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  } finally {
    if (!(await removeContainer({ name, env }))) {
      console.error(`Container cleanup failed: docker rm -f --volumes ${name}`);
      if (code === 0) code = 1;
    }
    await rm(envDir, { recursive: true, force: true });
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
  return interrupted || code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await runE2e({ args: process.argv.slice(2) });
}

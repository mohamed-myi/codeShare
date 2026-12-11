import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { allocatePorts } from "./lib/containers.mjs";
import { unexpectedErrors } from "./lib/log-scan.mjs";
import { buildServerEnv, keyPrefixFor } from "./multi-instance.mjs";

// The server's REDIS_KEY_PREFIX rule.
const KEY_PREFIX_RULE = /^[A-Za-z0-9:._-]{1,64}$/;

test("log scan flags errors, failed warnings, invalid payloads, crashes and plain-text errors", () => {
  const lines = [
    JSON.stringify({ level: 30, event: "server_listening" }),
    JSON.stringify({ level: 40, event: "room_join_rejected", reason: "room_not_found" }),
    JSON.stringify({ level: 50, event: "room_join_failed" }),
    JSON.stringify({ level: 50, event: "allowed_after_kill" }),
    JSON.stringify({ level: 60, event: "unhandled_rejection" }),
    JSON.stringify({ level: "info", event: "e2e_stub_server_ready" }),
    "(node:1) UnhandledPromiseRejectionWarning: boom",
    "> tsc",
    JSON.stringify({ level: 40, event: "yjs_snapshot_save_failed" }),
    JSON.stringify({ level: 40, event: "hint_request_rejected", reason: "invalid_payload" }),
    JSON.stringify({ level: 40, event: "warned_after_kill_failed" }),
    JSON.stringify({ level: 30, event: "retry_failed" }),
  ];

  const found = unexpectedErrors(lines, [
    { event: "allowed_after_kill" },
    { event: "warned_after_kill_failed" },
  ]);

  assert.deepEqual(found, [lines[2], lines[4], lines[6], lines[8], lines[9]]);
});

test("every server shares 1 Redis and 1 valid key prefix", () => {
  const keyPrefix = keyPrefixFor("ab12cd34");
  const env = buildServerEnv({
    base: { PATH: "/bin" },
    databaseUrl: "postgresql://codeshare@127.0.0.1:5432/db",
    redisUrl: "redis://127.0.0.1:6379",
    keyPrefix,
    stubUrl: "http://127.0.0.1:4100",
  });

  assert.match(keyPrefix, KEY_PREFIX_RULE);
  assert.equal(env.STATE_STORE, "redis");
  assert.equal(env.REDIS_KEY_PREFIX, keyPrefix);
  assert.equal(env.PORT, undefined);
  assert.equal(env.JUDGE0_API_URL, "http://127.0.0.1:4100/judge0");
  assert.equal(env.PATH, "/bin");
});

test("allocatePorts returns the requested number of distinct ports", async () => {
  const ports = await allocatePorts(5);

  assert.equal(ports.length, 5);
  assert.equal(new Set(ports).size, 5);
});

/** Runs the runner with fake docker and pnpm on PATH. */
async function launch(t, settings = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "codeshare-multi-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "calls.jsonl");
  const executable = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import path from 'node:path';
const settings = ${JSON.stringify(settings)};
const command = path.basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({command, args, pid: process.pid}) + '\\n');
if (command === 'docker') {
  if (args[0] === 'port') console.log('127.0.0.1:1');
} else if (args.includes('migrate')) {
  if (settings.hang) setInterval(() => {}, 1000);
  else if (settings.migrationFailure) process.exit(4);
}
`;
  for (const command of ["docker", "pnpm"]) {
    await writeFile(path.join(dir, command), executable, { mode: 0o755 });
  }
  const entry = path.join(dir, "entry.mjs");
  const runner = new URL("./multi-instance.mjs", import.meta.url).href;
  await writeFile(
    entry,
    `import { runMultiInstance } from ${JSON.stringify(runner)}; process.exitCode = await runMultiInstance({ startupTimeoutMs: 300, outputDir: ${JSON.stringify(dir)} });`,
  );
  const env = {
    ...process.env,
    PATH: `${dir}:${path.dirname(process.execPath)}:${process.env.PATH}`,
  };
  delete env.TEST_REDIS_URL;
  if (settings.redisUrl) env.TEST_REDIS_URL = settings.redisUrl;
  const child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  const completed = new Promise((resolve) =>
    child.on("close", (code) => resolve({ code, output })),
  );
  const calls = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { child, completed, calls };
}

const containerName = (call) => call.args[call.args.indexOf("--name") + 1];
const startedContainers = (calls) =>
  calls.filter((call) => call.command === "docker" && call.args[0] === "run").map(containerName);
const removedContainers = (calls) =>
  calls
    .filter((call) => call.command === "docker" && call.args[0] === "rm")
    .map((call) => call.args.at(-1));

test("a migration failure removes the database and starts no Redis", {
  timeout: 10_000,
}, async (t) => {
  const run = await launch(t, { migrationFailure: true });
  const result = await run.completed;
  assert.equal(result.code, 1, result.output);
  const calls = await run.calls();
  const started = startedContainers(calls);
  assert.equal(started.length, 1);
  assert.match(started[0], /-postgres$/);
  assert.deepEqual(removedContainers(calls), started);
});

test("without TEST_REDIS_URL it starts a disposable Redis and removes both containers", {
  timeout: 15_000,
}, async (t) => {
  // The fake Redis port refuses connections, so the run stops after Redis starts.
  const run = await launch(t);
  const result = await run.completed;
  assert.equal(result.code, 1, result.output);
  const calls = await run.calls();
  const started = startedContainers(calls);
  assert.deepEqual(
    started.map((name) => name.split("-").at(-1)),
    ["postgres", "redis"],
  );
  assert.deepEqual(removedContainers(calls), started);
});

test("with TEST_REDIS_URL it starts no Redis container", { timeout: 15_000 }, async (t) => {
  const run = await launch(t, { redisUrl: "redis://127.0.0.1:1" });
  const result = await run.completed;
  assert.equal(result.code, 1, result.output);
  const started = startedContainers(await run.calls());
  assert.equal(started.length, 1);
  assert.match(started[0], /-postgres$/);
});

for (const [signal, expected] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  test(`${signal} stops the run and removes its containers`, { timeout: 15_000 }, async (t) => {
    const run = await launch(t, { hang: true });
    let migrate;
    const deadline = Date.now() + 5_000;
    while (!migrate && Date.now() < deadline) {
      migrate = (await run.calls()).find((call) => call.args.includes("migrate"));
      if (!migrate) await delay(20);
    }
    assert.ok(migrate, "migration must be running before the interruption");
    run.child.kill(signal);
    const result = await run.completed;
    assert.equal(result.code, expected, result.output);
    const calls = await run.calls();
    assert.deepEqual(removedContainers(calls), startedContainers(calls));
    assert.throws(() => process.kill(migrate.pid, 0), { code: "ESRCH" });
  });
}

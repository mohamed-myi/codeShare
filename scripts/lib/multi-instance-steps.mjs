// @ts-check
import { SocketEvents } from "../../packages/shared/dist/index.js";
import { RoomClient } from "./room-client.mjs";
import { logEvents } from "./server-process.mjs";
import { expect, pause, waitUntil } from "./wait.mjs";

/**
 * @typedef {import("./server-process.mjs").ServerProcess} ServerProcess
 * @typedef {import("./redis-probe.mjs").RedisProbe} RedisProbe
 * @typedef {{
 *   signal: AbortSignal,
 *   origin: string,
 *   servers: {p1: ServerProcess, p2: ServerProcess},
 *   startServer: (name: string, port: number) => Promise<ServerProcess>,
 *   redis: RedisProbe,
 *   keyPrefix: string,
 *   timing: Timing,
 *   client: (name: string, roomCode: string) => RoomClient,
 *   report: (line: string) => void,
 * }} ScenarioContext
 * @typedef {{gracePeriodMs: number, hintConsentMs: number, hintCooldownMs: number, sweepIntervalMs: number}} Timing
 * @typedef {{roomCode: string, a: RoomClient, b: RoomClient}} SharedRoom
 * @typedef {{roomCode: string, stayer: RoomClient, leaver: RoomClient}} LeaverRoom
 */

// The server's heartbeat key TTL. It has no setting.
export const HEARTBEAT_TTL_MS = 15_000;
// Longer than 2 deadline polls and 2 sweeps, so a duplicate would show up.
export const QUIET_MS = 3_000;

/**
 * @param {string} name
 * @param {() => Promise<void>} work
 * @param {(line: string) => void} report
 */
export async function runStep(name, work, report) {
  const started = Date.now();
  try {
    await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Step "${name}" failed: ${message}`);
  }
  report(`PASS ${name} (${Date.now() - started} ms)`);
}

/**
 * @param {string} serverUrl
 * @param {string} origin
 */
export async function createRoom(serverUrl, origin) {
  const response = await fetch(`${serverUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ mode: "collaboration", displayName: "Host" }),
    signal: AbortSignal.timeout(5_000),
  });
  expect(response.status === 201, `Room creation answered ${response.status}`);
  const body = await response.json();
  return /** @type {string} */ (body.roomCode);
}

/**
 * @param {string} serverUrl
 * @param {string} roomCode
 * @returns {Promise<{exists: boolean, userCount?: number}>}
 */
export async function roomInfo(serverUrl, roomCode) {
  const response = await fetch(`${serverUrl}/api/rooms/${roomCode}`, {
    signal: AbortSignal.timeout(5_000),
  });
  expect(response.ok, `Room lookup answered ${response.status}`);
  return response.json();
}

/**
 * A on p1 creates and joins, B joins on p2, and each sees the other.
 * @param {ScenarioContext} ctx
 * @returns {Promise<SharedRoom>}
 */
export async function joinAcrossInstances(ctx) {
  const { p1, p2 } = ctx.servers;
  const roomCode = await createRoom(p1.url, ctx.origin);
  const a = ctx.client("A", roomCode);
  const b = ctx.client("B", roomCode);
  await a.enter(p1.url);
  const sinceA = a.mark();
  await b.enter(p2.url);
  await a.waitFor(SocketEvents.USER_JOINED, {
    since: sinceA,
    accept: (payload) => payload.userId === b.userId,
  });
  const seen = b.sync?.users.find((user) => user.id === a.userId);
  expect(seen?.connected, "B's room state doesn't show A connected");
  await a.openEditor();
  await b.openEditor();
  return { roomCode, a, b };
}

/**
 * A creates a room for a leaver on 1 instance and a stayer on the other.
 * @param {ScenarioContext} ctx
 * @param {{leaverUrl: string, stayerUrl: string, names: [string, string]}} options
 * @returns {Promise<LeaverRoom>}
 */
export async function seatLeaver(ctx, { leaverUrl, stayerUrl, names }) {
  const roomCode = await createRoom(stayerUrl, ctx.origin);
  const stayer = ctx.client(names[1], roomCode);
  await stayer.enter(stayerUrl);
  const since = stayer.mark();
  const leaver = ctx.client(names[0], roomCode);
  await leaver.enter(leaverUrl);
  await stayer.waitFor(SocketEvents.USER_JOINED, {
    since,
    accept: (payload) => payload.userId === leaver.userId,
  });
  return { roomCode, stayer, leaver };
}

/**
 * Selects the seeded medium problem, so 2 hints are allowed.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 */
export async function selectProblem(ctx, { a, b }) {
  const response = await fetch(`${ctx.servers.p1.url}/api/problems?difficulty=medium`, {
    signal: AbortSignal.timeout(5_000),
  });
  expect(response.ok, `The problem list answered ${response.status}`);
  /** @type {{problems: {id: string, slug: string}[]}} */
  const body = await response.json();
  const problem = body.problems.find((candidate) => candidate.slug === "group-anagrams");
  expect(problem, "The seeded problem group-anagrams is missing");
  const marks = [a.mark(), b.mark()];
  a.emit(SocketEvents.PROBLEM_SELECT, { problemId: problem.id });
  for (const [index, client] of [a, b].entries()) {
    await client.waitFor(SocketEvents.PROBLEM_LOADED, {
      since: marks[index],
      accept: (payload) => payload.problem.id === problem.id,
      failOn: [SocketEvents.PROBLEM_ERROR],
    });
  }
  await waitUntil(() => a.editor?.text() !== "" && a.editor?.text() === b.editor?.text(), {
    timeoutMs: 10_000,
    what: "both editors to hold the boilerplate",
    signal: ctx.signal,
  });
}

/**
 * Appends text in 1 editor and waits until every editor holds the same text.
 * @param {ScenarioContext} ctx
 * @param {RoomClient} writer
 * @param {RoomClient[]} clients
 * @param {string} text
 */
export async function appendAndConverge(ctx, writer, clients, text) {
  expect(writer.editor, `${writer.name} has no editor`);
  writer.editor.append(text);
  const expected = writer.editor.text();
  await waitUntil(() => clients.every((client) => client.editor?.text() === expected), {
    timeoutMs: 10_000,
    what: `the edit by ${writer.name} to reach ${clients.map((client) => client.name).join(", ")}`,
    signal: ctx.signal,
  });
  return expected;
}

/**
 * Edits both ways, then runs the code from `runner` and compares what each user got.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 * @param {string} label
 */
export async function editAndRun(ctx, { a, b }, label) {
  await appendAndConverge(ctx, a, [a, b], `# A ${label}\n`);
  await appendAndConverge(ctx, b, [a, b], `# B ${label}\n`);
  await runAndCompare(a, [a, b]);
}

/**
 * @param {RoomClient} runner
 * @param {RoomClient[]} clients
 */
export async function runAndCompare(runner, clients) {
  const marks = clients.map((client) => client.mark());
  runner.emit(SocketEvents.CODE_RUN);
  const results = [];
  for (const [index, client] of clients.entries()) {
    const since = marks[index];
    const failOn = [SocketEvents.EXECUTION_ERROR];
    await client.waitFor(SocketEvents.EXECUTION_STARTED, { since, failOn });
    results.push(
      await client.waitFor(SocketEvents.EXECUTION_RESULT, { since, failOn, timeoutMs: 30_000 }),
    );
  }
  const first = JSON.stringify(results[0]);
  expect(
    results.every((result) => JSON.stringify(result) === first),
    `Run results differ between users: ${results.map((result) => JSON.stringify(result)).join(" vs ")}`,
  );
}

/**
 * B asks, A approves, and both get the same hint.
 * @param {SharedRoom} room
 */
export async function approvedHint({ a, b }) {
  const marks = [a.mark(), b.mark()];
  b.emit(SocketEvents.HINT_REQUEST);
  const pending = await a.waitFor(SocketEvents.HINT_PENDING, { since: marks[0] });
  a.emit(SocketEvents.HINT_APPROVE, { requestId: pending.requestId });
  const failOn = [SocketEvents.HINT_ERROR, SocketEvents.HINT_DENIED];
  const hints = [];
  for (const [index, client] of [a, b].entries()) {
    const done = await client.waitFor(SocketEvents.HINT_DONE, { since: marks[index], failOn });
    hints.push(done.fullHint);
  }
  expect(hints[0] && hints[0] === hints[1], "Users got different or empty hints");
}

/**
 * B asks again and nobody answers: the request times out exactly once.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 */
export async function unansweredHint(ctx, { a, b }) {
  await pause(ctx.timing.hintCooldownMs + 200, ctx.signal);
  const marks = [a.mark(), b.mark()];
  b.emit(SocketEvents.HINT_REQUEST);
  await a.waitFor(SocketEvents.HINT_PENDING, {
    since: marks[0],
    failOn: [SocketEvents.HINT_ERROR],
  });
  await b.waitFor(SocketEvents.HINT_DENIED, {
    since: marks[1],
    timeoutMs: ctx.timing.hintConsentMs + 10_000,
  });
  await pause(QUIET_MS, ctx.signal);
  const denied = b.count(SocketEvents.HINT_DENIED, { since: marks[1] });
  expect(denied === 1, `The requester got ${denied} denials`);
  const logged = [ctx.servers.p1, ctx.servers.p2]
    .flatMap((server) => logEvents(server, "hint_request_denied"))
    .filter((entry) => entry.reason === "consent_timeout").length;
  expect(logged === 1, `The servers logged ${logged} consent timeouts`);
  expect(a.sync?.pendingHintRequest === null, "A's room state still shows a pending hint");
}

/**
 * The stayer is told once that the leaver left and, after the grace period, once that
 * the leaver was removed.
 * @param {ScenarioContext} ctx
 * @param {LeaverRoom & {since: number, serverUrl: string, releaseWithinMs: number}} options
 */
export async function expectRemovedOnce(ctx, options) {
  const { stayer, leaver, since } = options;
  const isLeaver = (/** @type {{userId: string}} */ payload) => payload.userId === leaver.userId;
  await stayer.waitFor(SocketEvents.USER_LEFT, {
    since,
    accept: isLeaver,
    timeoutMs: options.releaseWithinMs,
  });
  await stayer.waitFor(SocketEvents.YJS_TOKEN_ROTATED, {
    since,
    timeoutMs: ctx.timing.gracePeriodMs + 10_000,
  });
  const leftAt = stayer.find(SocketEvents.USER_LEFT, { since, accept: isLeaver })?.atMs ?? 0;
  const removedAt = stayer.find(SocketEvents.YJS_TOKEN_ROTATED, { since })?.atMs ?? 0;
  const gapMs = removedAt - leftAt;
  ctx.report(`  ${leaver.name} removed ${gapMs} ms after it left`);
  // USER_LEFT can reach the stayer late, so allow 1 sweep interval.
  const earliestMs = ctx.timing.gracePeriodMs - ctx.timing.sweepIntervalMs;
  expect(gapMs >= earliestMs, `${leaver.name} was removed only ${gapMs} ms after it left`);
  await pause(QUIET_MS, ctx.signal);
  const left = stayer.count(SocketEvents.USER_LEFT, { since, accept: isLeaver });
  const removed = stayer.count(SocketEvents.YJS_TOKEN_ROTATED, { since });
  expect(left === 1 && removed === 1, `${stayer.name} got ${left} departures, ${removed} removals`);
  const info = await roomInfo(options.serverUrl, options.roomCode);
  expect(info.userCount === 1, `Room has ${info.userCount} users after the removal`);
}

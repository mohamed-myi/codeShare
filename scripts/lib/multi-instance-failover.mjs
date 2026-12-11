// @ts-check
import { setTimeout as delay } from "node:timers/promises";
import { JOIN_REJECTION_CODES, SocketEvents } from "../../packages/shared/dist/index.js";
import {
  appendAndConverge,
  editAndRun,
  expectRemovedOnce,
  HEARTBEAT_TTL_MS,
  QUIET_MS,
  roomInfo,
  seatLeaver,
} from "./multi-instance-steps.mjs";
import { logEvents, signalProcess } from "./server-process.mjs";
import { expect, pause, waitUntil } from "./wait.mjs";

/**
 * @typedef {import("./multi-instance-steps.mjs").ScenarioContext} ScenarioContext
 * @typedef {import("./multi-instance-steps.mjs").SharedRoom} SharedRoom
 * @typedef {import("./room-client.mjs").RoomClient} RoomClient
 * @typedef {import("./server-process.mjs").ManagedProcess} ManagedProcess
 * @typedef {{userIds: string[], problemId: string | null, hintsUsed: number, text: string}} RoomSnapshot
 */

// The server's force-exit timer.
const FORCE_EXIT_MS = 10_000;
// The dead key outlives the kill by at least the TTL minus 1 beat interval (TTL / 3), less 1s of slack.
const EARLIEST_TAKEOVER_MS = HEARTBEAT_TTL_MS - HEARTBEAT_TTL_MS / 3 - 1_000;

/**
 * The server must refuse every reconnect with session_active until the dead key can expire.
 * @param {number} seatedAfterMs
 * @param {string[]} refusals
 */
function expectSeatHeldUntilExpiry(seatedAfterMs, refusals) {
  expect(
    seatedAfterMs >= EARLIEST_TAKEOVER_MS,
    `A took the seat ${seatedAfterMs} ms after the kill, before p1's heartbeat key could expire`,
  );
  const others = refusals.filter((refusal) => refusal !== JOIN_REJECTION_CODES.SESSION_ACTIVE);
  expect(others.length === 0, `A's reconnect was refused for another reason: ${others.join(", ")}`);
}

/**
 * SIGKILL p1: A moves to p2 with its token, B stays, and C (only on p1) is removed once.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 */
export async function killFirstInstance(ctx, room) {
  const { a, b } = room;
  const { p1, p2 } = ctx.servers;
  const leaving = await seatLeaver(ctx, {
    leaverUrl: p1.url,
    stayerUrl: p2.url,
    names: ["C", "D"],
  });
  const sinceB = b.mark();
  const sinceD = leaving.stayer.mark();
  const before = await snapshot(ctx, room, a, "A before the kill");
  signalProcess(p1, "SIGKILL");
  await waitForExit(p1, 5_000);
  a.close();
  leaving.leaver.close();
  const started = Date.now();
  const { attempts, refusals } = await a.enter(p2.url, {
    useToken: true,
    timeoutMs: HEARTBEAT_TTL_MS + 15_000,
  });
  const seatedAfterMs = Date.now() - started;
  ctx.report(`  A seated on p2 ${seatedAfterMs} ms after the kill (${attempts} joins)`);
  expectSeatHeldUntilExpiry(seatedAfterMs, refusals);
  await expectSameRoom(ctx, room, [a], before);
  expect(b.count("disconnect", { since: sinceB }) === 0, "B was disconnected");
  expect(!b.editor?.isClosed(), "B's editor connection closed");
  await editAndRun(ctx, room, "after the kill");
  await expectRemovedOnce(ctx, {
    ...leaving,
    since: sinceD,
    serverUrl: p2.url,
    releaseWithinMs: HEARTBEAT_TTL_MS + ctx.timing.sweepIntervalMs + 15_000,
  });
  leaving.stayer.close();
}

/**
 * Starts a new p1, then SIGTERMs p2: its users move to p1 and nobody is removed,
 * except E, who never comes back.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 */
export async function terminateSecondInstance(ctx, room) {
  const { a, b } = room;
  const p1 = await ctx.startServer("p1-restarted", ctx.servers.p1.port);
  ctx.servers.p1 = p1;
  const { p2 } = ctx.servers;
  const leaving = await seatLeaver(ctx, {
    leaverUrl: p2.url,
    stayerUrl: p1.url,
    names: ["E", "F"],
  });
  const marks = [a.mark(), b.mark(), leaving.leaver.mark()];
  const sinceF = leaving.stayer.mark();
  // Typed just before the signal, so only the shutdown flush can save it.
  const before = await snapshot(ctx, room, b, "B before SIGTERM");
  const signalledAt = Date.now();
  signalProcess(p2, "SIGTERM");
  for (const [index, client] of [a, b, leaving.leaver].entries()) {
    await client.waitFor("disconnect", { since: marks[index], timeoutMs: FORCE_EXIT_MS + 2_000 });
  }
  leaving.leaver.close();
  for (const client of [a, b]) await client.enter(p1.url, { useToken: true });
  await expectCleanExit(ctx, p2, signalledAt);
  expect(await ctx.redis.exists(`${ctx.keyPrefix}room:${room.roomCode}`), "Room key is gone");
  await expectSameRoom(ctx, room, [a, b], before);
  await expectRemovedOnce(ctx, {
    ...leaving,
    since: sinceF,
    serverUrl: p1.url,
    releaseWithinMs: 10_000,
  });
  const graceOver = signalledAt + ctx.timing.gracePeriodMs + QUIET_MS;
  await pause(Math.max(0, graceOver - Date.now()), ctx.signal);
  const info = await roomInfo(p1.url, room.roomCode);
  expect(info.userCount === 2, `Room has ${info.userCount} users after the grace period`);
  for (const [index, client] of [a, b].entries()) {
    const removals = client.count(SocketEvents.YJS_TOKEN_ROTATED, { since: marks[index] });
    expect(removals === 0, `${client.name} saw ${removals} removals`);
  }
  await editAndRun(ctx, room, "after SIGTERM");
  leaving.stayer.close();
}

/**
 * Exit 0 before the force timer, every shutdown step done, the heartbeat key gone.
 * @param {ScenarioContext} ctx
 * @param {import("./server-process.mjs").ServerProcess} server
 * @param {number} signalledAt
 */
async function expectCleanExit(ctx, server, signalledAt) {
  const exit = await waitForExit(server, FORCE_EXIT_MS + 5_000);
  const tookMs = exit.atMs - signalledAt;
  ctx.report(`  p2 exited with code ${exit.code} ${tookMs} ms after SIGTERM`);
  expect(exit.code === 0 && exit.signal === null, `p2 exited with ${exit.code ?? exit.signal}`);
  expect(tookMs < FORCE_EXIT_MS, `p2 took ${tookMs} ms to exit`);
  for (const event of ["graceful_shutdown_step_failed", "graceful_shutdown_force_exit"]) {
    expect(logEvents(server, event).length === 0, `p2 logged ${event}`);
  }
  expect(logEvents(server, "graceful_shutdown_complete").length === 1, "p2 didn't finish shutdown");
  const released = logEvents(server, "instance_rooms_released")[0]?.released_users;
  expect(released === 3, `p2 released ${released} users, expected A, B and E`);
  const heartbeatKey = `${ctx.keyPrefix}instance:${server.instanceId}`;
  expect(!(await ctx.redis.exists(heartbeatKey)), "p2's heartbeat key is still in Redis");
}

/**
 * Types a line, waits for both users to hold it, and records the room as both see it.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 * @param {RoomClient} writer
 * @param {string} label
 * @returns {Promise<RoomSnapshot>}
 */
async function snapshot(ctx, room, writer, label) {
  const text = await appendAndConverge(ctx, writer, [room.a, room.b], `# ${label}\n`);
  const sync = room.b.sync;
  expect(sync, "B has no room state");
  return {
    userIds: [room.a.userId, room.b.userId],
    problemId: sync.problemId,
    hintsUsed: sync.hintsUsed,
    text,
  };
}

/**
 * Same user ids, problem, hint count and code as before the failure.
 * @param {ScenarioContext} ctx
 * @param {SharedRoom} room
 * @param {RoomClient[]} moved
 * @param {RoomSnapshot} before
 */
async function expectSameRoom(ctx, room, moved, before) {
  const ids = [room.a.userId, room.b.userId];
  expect(ids.join() === before.userIds.join(), `User ids changed: ${ids} vs ${before.userIds}`);
  const last = moved[moved.length - 1];
  const sync = last.sync;
  expect(sync, `${last.name} has no room state`);
  const users = sync.users.map((user) => user.id).sort();
  expect(users.join() === [...before.userIds].sort().join(), `Room users are ${users}`);
  expect(
    sync.users.every((user) => user.connected),
    "Not every user shows as connected",
  );
  expect(sync.problemId === before.problemId, "The problem changed");
  expect(sync.hintsUsed === before.hintsUsed, `hintsUsed is ${sync.hintsUsed}`);
  for (const client of moved) {
    await client.openEditor();
    await waitUntil(() => client.editor?.text() === before.text, {
      timeoutMs: 10_000,
      what: `${client.name}'s new editor to hold the code from before`,
      signal: ctx.signal,
    });
  }
}

/**
 * @param {ManagedProcess} managed
 * @param {number} timeoutMs
 */
async function waitForExit(managed, timeoutMs) {
  const timer = delay(timeoutMs, undefined, { ref: false }).then(() => undefined);
  const exit = await Promise.race([managed.exited, timer]);
  expect(exit, `${managed.name} still runs ${timeoutMs} ms after the signal`);
  return exit;
}

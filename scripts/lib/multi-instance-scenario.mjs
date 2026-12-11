// @ts-check
import { unexpectedErrors } from "./log-scan.mjs";
import { killFirstInstance, terminateSecondInstance } from "./multi-instance-failover.mjs";
import {
  appendAndConverge,
  approvedHint,
  joinAcrossInstances,
  runAndCompare,
  runStep,
  selectProblem,
  unansweredHint,
} from "./multi-instance-steps.mjs";
import { stopProcess } from "./server-process.mjs";
import { expect } from "./wait.mjs";

/**
 * @typedef {import("./multi-instance-steps.mjs").ScenarioContext} ScenarioContext
 * @typedef {import("./multi-instance-steps.mjs").SharedRoom} SharedRoom
 * @typedef {import("./server-process.mjs").ManagedProcess} ManagedProcess
 */

/**
 * Runs every step in order and throws on the first failure.
 * @param {ScenarioContext} ctx
 * @param {{processes: ManagedProcess[]}} watched Every server started so far, for the log scan.
 */
export async function runScenario(ctx, watched) {
  /** @param {string} name @param {() => Promise<void>} work */
  const step = (name, work) => runStep(name, work, ctx.report);
  /** @type {SharedRoom | undefined} */
  let joined;
  await step("A on p1 and B on p2 join 1 room and see each other", async () => {
    joined = await joinAcrossInstances(ctx);
  });
  const room = /** @type {SharedRoom} */ (joined);
  await step("A selects a problem and both get it", () => selectProblem(ctx, room));
  await step("Edits converge both ways", async () => {
    await appendAndConverge(ctx, room.a, [room.a, room.b], "# typed by A on p1\n");
    await appendAndConverge(ctx, room.b, [room.a, room.b], "# typed by B on p2\n");
  });
  await step("A runs the code; both get started and the same result", () =>
    runAndCompare(room.a, [room.a, room.b]),
  );
  await step("B asks for a hint, A approves, both get it", () => approvedHint(room));
  await step("An unanswered hint request times out exactly once", () => unansweredHint(ctx, room));
  await step(
    "SIGKILL p1, start a new p1: A moves to p2 unchanged, B stays, C is removed once",
    () => killFirstInstance(ctx, room),
  );
  await step("SIGTERM p2: A and B move to the new p1 at once, E is removed once", () =>
    terminateSecondInstance(ctx, room),
  );
  await step("p1 stops cleanly and no process logged an unexpected error", async () => {
    room.a.close();
    room.b.close();
    const exit = await stopProcess(ctx.servers.p1);
    expect(exit.code === 0, `p1 exited with ${exit.code ?? exit.signal}`);
    expectCleanLogs(watched.processes);
  });
}

/** @param {ManagedProcess[]} processes */
function expectCleanLogs(processes) {
  const found = processes.flatMap((managed) =>
    unexpectedErrors(managed.lines).map((line) => `${managed.name}: ${line}`),
  );
  expect(found.length === 0, `Unexpected error output:\n${found.slice(0, 10).join("\n")}`);
}

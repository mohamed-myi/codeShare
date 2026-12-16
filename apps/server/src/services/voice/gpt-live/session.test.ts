import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Room } from "../../../models/Room.js";
import { authorized } from "./route.js";
import { type Append, offlineCoach, Session } from "./session.js";

const initial = {
  revision: 0,
  explanation: 0,
  code: "def twoSum(self, nums, target):",
  title: "Two Sum",
  description: "Exactly one valid answer exists.",
  run: null,
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = (ms = 201) => vi.advanceTimersByTimeAsync(ms);
function trial(transport = offlineCoach) {
  const messages: Append[] = [];
  const signals: unknown[] = [];
  const session = new Session({
    initial,
    transport,
    send: (m) => messages.push(m),
    emit: (m) => signals.push(m),
    fault: () => {
      throw Error("unexpected fault");
    },
  });
  let time = 0;
  function say(delta: string, start_ms = ++time) {
    session.event({
      type: "session.input_transcript.delta",
      event_id: `t${start_ms}`,
      delta,
      start_ms,
      end_ms: start_ms + 1,
    });
  }
  function ask(id = "a") {
    session.event({
      type: "session.delegation.created",
      event_id: crypto.randomUUID(),
      offset_ms: time,
      delegation: { id, type: "delegation", target: "client" },
    });
  }
  const spoken = () =>
    messages.filter((m) => m.type === "session.commentary.append").map((m) => m.content);
  return { session, say, ask, spoken, signals, messages };
}
it("correction starts on partials and reuses only the latest answer once", async () => {
  const { say, ask, spoken, session, signals } = trial();
  session.speech(true);
  say("I will sort");
  await tick();
  expect(signals).toContainEqual({ kind: "analysisStart" });
  say(" actually use a map");
  await tick();
  ask();
  ask();
  expect(spoken()).toEqual([]);
  session.speech(false);
  await tick(900);
  ask("b");
  await tick();
  expect(spoken()).toEqual([expect.stringMatching(/map/i)]);
  expect(signals.filter((s) => (s as { kind: string }).kind === "analysisStart")).toHaveLength(2);
});
it("pause waits through three seconds without delegation", async () => {
  const { say, ask, spoken } = trial();
  say("I am thinking");
  await tick(3000);
  expect(spoken()).toEqual([]);
  say(" of a map");
  ask();
  await tick(900);
  expect(spoken()).toHaveLength(1);
});
it("quiet holds across edits for a minute until speech", async () => {
  const { say, ask, spoken, session } = trial();
  say("Please be quiet for a minute");
  ask();
  session.update({ ...initial, revision: 1 });
  await tick(60000);
  expect(spoken()).toEqual([]);
  say(" now I use a map");
  ask("b");
  await tick(900);
  expect(spoken()).toHaveLength(1);
});
it("acknowledge does not cut off the question", async () => {
  const { say, ask, spoken, messages } = trial();
  say("I use a map");
  ask();
  await tick(900);
  const count = messages.length;
  say(" mm-hmm");
  await tick();
  expect(messages.slice(count).some((m) => m.type === "session.instructions.append")).toBe(false);
  expect(spoken()).toHaveLength(1);
});
it("interrupt by wait or button cancels pending output and retains correction", async () => {
  const { say, ask, spoken, session } = trial();
  say("sort first");
  ask();
  await tick(900);
  say(" wait");
  say(" use a map");
  ask("b");
  session.interrupt();
  await tick(900);
  expect(spoken()).toHaveLength(1);
  say(" instead");
  ask("c");
  await tick(900);
  expect(spoken()[1]).toMatch(/map/i);
});
it("edit and run discard reverse late returns and identical snapshots", async () => {
  const releases: ((s: string) => void)[] = [];
  const { session, say, ask, spoken } = trial(
    (_body, signal) =>
      new Promise((resolve) => {
        releases.push(resolve);
        void signal;
      }),
  );
  say("sorting");
  ask();
  await tick(2000);
  for (const revision of [1, 2]) {
    session.update({ ...initial, revision });
    await tick();
  }
  const next = { ...initial, revision: 2, run: { passed: 1, total: 2 } };
  session.update(next);
  session.update(next);
  await tick();
  expect(releases).toHaveLength(4);
  for (const [i, resolve] of [...releases.entries()].reverse()) {
    resolve(`Question ${i}?`);
    await tick();
  }
  expect(spoken()).toEqual(["Question 3?"]);
});
it("identifier merges out of order and ignores replay", async () => {
  const { say, ask, spoken, signals } = trial();
  say(" O(n log n)", 2);
  say("seen_ids", 1);
  say("seen_ids", 1);
  ask();
  await tick(900);
  expect(spoken()[0]).toMatch(/seen_ids.*O\(n log n\)/);
  expect(signals.filter((s) => (s as { kind: string }).kind === "caption")).toHaveLength(2);
});
it("clarify uses public constraints", async () => {
  const { say, ask, spoken } = trial();
  say("clarify the constraints");
  ask();
  await tick(900);
  expect(spoken()[0]).toContain(initial.description);
});
it("rejects malformed fragments and drops callbacks on close", async () => {
  const { session, say, ask, spoken } = trial();
  expect(() => session.event({ type: "session.input_transcript.delta", delta: 4 })).toThrow();
  say("sort");
  ask();
  session.close();
  await tick(5000);
  expect(spoken()).toEqual([]);
});
it("requires trusted solo membership and rejects cross-room requests", () => {
  const room = new Room("abc", "collaboration");
  room.problemId = "two-sum";
  const scope = {
    room,
    code: "abc",
    socketId: "s",
    origin: "http://localhost:5173",
    allowed: ["http://localhost:5173"],
  };
  expect(authorized(scope)).toBe(false);
  room.users.push({ socketId: "s", connected: true } as Room["users"][number]);
  expect(authorized(scope)).toBe(true);
  expect(authorized({ ...scope, origin: undefined })).toBe(false);
  expect(authorized({ ...scope, code: "xyz" })).toBe(false);
  room.users.push(room.users[0]);
  expect(authorized(scope)).toBe(false);
});
it("answers social and wrap-up turns briefly without scoring", async () => {
  const { say, ask, spoken } = trial();
  say("Hello");
  ask();
  await tick(900);
  expect(spoken()[0]).toMatch(/hello/i);
  say(" Please wrap up");
  ask("wrap");
  await tick(900);
  expect(spoken()[1]).toMatch(/thanks/i);
});
it("does not lose a quiet request split across fragments", async () => {
  const { say, ask, spoken } = trial();
  say("Please be qui");
  say("et");
  say(" for a minute");
  ask();
  await tick(60000);
  expect(spoken()).toEqual([]);
});
it("holds an early delegation on an unfinished thought", async () => {
  const { say, ask, spoken } = trial();
  say("I am thinking");
  ask();
  await tick(3000);
  expect(spoken()).toEqual([]);
  say(" of a map");
  await tick(900);
  expect(spoken()).toHaveLength(1);
});
it("resolves a delegation without any transcript silently", async () => {
  const { ask, messages, spoken } = trial();
  ask();
  await tick(16000);
  expect(spoken()).toEqual([]);
  expect(messages.filter((m) => m.delegation_id === "a" && m.content)).toHaveLength(1);
});
it("caps the in-memory transcript and never sends hidden fields to the coach", async () => {
  const work = vi.fn(offlineCoach);
  const { say } = trial(work);
  say("a".repeat(4096));
  say("b".repeat(4096));
  say("c".repeat(4096));
  await tick();
  const data = JSON.parse(work.mock.calls[0][0].messages[1].content);
  expect(data.transcript).toBe("b".repeat(4096) + "c".repeat(4096));
  expect(Object.keys(data.context).sort()).toEqual(Object.keys(initial).sort());
});
it("drops replayed fragments even across a new event envelope", async () => {
  const { say, session, signals } = trial();
  say("map", 1);
  session.event({
    type: "session.input_transcript.delta",
    event_id: "replay",
    start_ms: 1,
    end_ms: 2,
    delta: "map",
  });
  await tick();
  expect(signals.filter((s) => (s as { kind: string }).kind === "caption")).toHaveLength(1);
});

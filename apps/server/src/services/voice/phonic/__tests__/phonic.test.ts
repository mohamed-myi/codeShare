import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "../../../../models/Room.js";
import type { CoachTransport } from "../../coach.js";
import { Bridge } from "../bridge.js";
import { fakeCoach, offline } from "../offline.js";
import { config, parseProvider } from "../protocol.js";
import { eligible } from "../route.js";
import { correction, wav } from "./wav.js";

const initial = {
  revision: 0,
  explanation: 0,
  title: "Two Sum",
  description: "You may not use the same element twice.",
  code: "class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        pass",
  run: null,
};
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
function setup(coach: CoachTransport = fakeCoach) {
  const events: string[] = [];
  const sent: string[] = [];
  const peer = offline((message) => bridge.provider(message));
  const bridge: Bridge = new Bridge({
    initial,
    coach,
    send: (message) => {
      sent.push(message.type === "audio_chunk" ? "audio_chunk" : JSON.stringify(message));
      peer.send(message);
    },
    emit: (message) =>
      events.push(JSON.stringify(message, (key, value) => (key === "audio" ? undefined : value))),
    fault: () => events.push("fault"),
  });
  bridge.start();
  async function play(parts: [number, number][]) {
    const data = wav(parts);
    for (let i = 44; i < data.length; i += 640) {
      bridge.input(data.subarray(i, i + 640));
      await tick(20);
    }
  }
  return {
    bridge,
    events,
    sent,
    play,
    output: () => events.filter((e) => e.includes('"kind":"audio"')),
  };
}
it("pins the agent and only one asynchronous tool", () => {
  expect(config).toMatchObject({
    model: "phonic-1.1",
    default_language: "en",
    voice_id: "sabrina",
    tools: [
      { type: "custom_websocket", execution_mode: "async", can_run_during_user_speech: true },
    ],
  });
});
describe.each([1, 2, 3])("offline repetition %i", () => {
  it("correction starts before the end, streams during work and speaks only the map", async () => {
    const { play, events, output, sent } = setup();
    await play(correction);
    expect(events.filter((e) => e.includes("analysisStart"))).toHaveLength(2);
    expect(sent.filter((e) => e.includes("audio_chunk"))).toHaveLength(90);
    expect(output()).toHaveLength(1);
    expect(output()[0]).toContain("map");
    expect(events.join()).toContain("discarded");
    expect(events).not.toContain("fault");
  });
  it("pause holds a question through three seconds", async () => {
    const { play, output } = setup();
    await play([
      [1200, 500],
      [0, 3000],
    ]);
    expect(output()).toHaveLength(0);
    await play([
      [800, 500],
      [0, 500],
    ]);
    expect(output()).toHaveLength(1);
  });
  it("quiet persists across edits for a minute", async () => {
    const { play, bridge, output } = setup();
    await play([
      [1600, 400],
      [0, 300],
    ]);
    bridge.update({ ...initial, revision: 1, code: "a" });
    await play([[0, 60000]]);
    expect(output()).toHaveLength(0);
    await play([
      [800, 400],
      [0, 400],
    ]);
    expect(output()).toHaveLength(1);
  });
  it("acknowledge does not interrupt or repeat", async () => {
    const { play, events, output } = setup();
    await play(correction);
    events.length = 0;
    await play([
      [2000, 180],
      [0, 300],
    ]);
    expect(events.join()).not.toContain("clear");
    expect(output()).toHaveLength(0);
  });
  it("interrupt, late chunks and spoken correction", async () => {
    const { bridge, play, events, output } = setup();
    await play(correction);
    events.length = 0;
    await play([
      [2400, 300],
      [400, 500],
      [0, 500],
    ]);
    expect(events.filter((e) => e.includes("clear")).length).toBeGreaterThan(1);
    expect(output().at(-1)).toContain("sort");
    bridge.interrupt();
    expect(events.at(-1)).toContain("clear");
    bridge.provider({ type: "audio_chunk", audio: "AAAAAA==", text: "stale" });
    expect(output()).toHaveLength(1);
    expect(events).toContain("fault");
  });
  it("edit twice and Run, duplicate callbacks, reverse completion, stop", async () => {
    const jobs: ((s: string) => void)[] = [];
    const { bridge, play, output, events, sent } = setup(
      () => new Promise((resolve) => jobs.push(resolve)),
    );
    await play([
      [400, 600],
      [0, 1600],
    ]);
    bridge.update(initial);
    for (const revision of [1, 2]) {
      bridge.update({ ...initial, revision, code: String(revision) });
      await tick(210);
    }
    bridge.update({ ...initial, revision: 2, code: "2", run: { passed: 1, total: 2 } });
    await tick(210);
    expect(jobs).toHaveLength(4);
    for (const resolve of jobs.reverse()) {
      resolve(jobs.indexOf(resolve) === 0 ? "current?" : "stale?");
      await tick(10);
    }
    expect(output()).toHaveLength(1);
    expect(output()[0]).toContain("current");
    expect(sent.join()).toContain("cancelled");
    expect(events.join()).toContain("discarded");
    bridge.close();
    const n = events.length;
    await play(correction);
    expect(events).toHaveLength(n);
  });
  it("identifier preserves seen_ids and complexity", async () => {
    const { play, output } = setup();
    await play([
      [2800, 600],
      [0, 500],
    ]);
    expect(output()[0]).toContain("seen_ids");
    expect(output()[0]).toContain("O(n log n)");
  });
  it("clarify quotes public constraint", async () => {
    const { play, output } = setup();
    await play([
      [3200, 600],
      [0, 500],
    ]);
    expect(output()[0]).toContain("same element twice");
  });
});
it.each(["!", "AAAA", "", "AA==", "AAAAAA==\n"])("rejects invalid PCM %s", (audio) => {
  expect(() => parseProvider({ type: "audio_chunk_response", text: "hi", audio })).toThrow();
});
it("accepts the documented response name and wire value", () => {
  for (const type of ["audio_chunk", "audio_chunk_response"])
    expect(parseProvider({ type, text: "hi", audio: "AAA=" })).toBeDefined();
});
it("fails closed on input overflow and unknown tools", () => {
  const a = setup();
  a.bridge.input(Buffer.alloc(641));
  expect(a.events).toContain("fault");
  const b = setup();
  b.bridge.provider({ type: "tool_call", tool_name: "other", tool_call_id: "a", parameters: {} });
  expect(b.events).toContain("fault");
});
it("denies cross-room, join and lost membership", () => {
  const room = new Room("abc", "collaboration");
  room.problemId = "two-sum";
  room.addUser("A", "peer", "s");
  const seat = { roomCode: "abc", socketId: "s", problemId: "two-sum" };
  expect(eligible(room, seat)).toBe(true);
  expect(eligible(room, { ...seat, roomCode: "def" })).toBe(false);
  expect(eligible(room, { ...seat, socketId: "z" })).toBe(false);
  room.addUser("B", "peer", "b");
  expect(eligible(room, seat)).toBe(false);
});
it("times out setup and ignores a late ready after cancellation", async () => {
  const fault = vi.fn(),
    emit = vi.fn();
  const bridge = new Bridge({ initial, coach: fakeCoach, send: vi.fn(), fault, emit });
  bridge.start();
  await tick(10001);
  bridge.provider({ type: "conversation_created", conversation_id: "late" });
  bridge.provider({ type: "ready_to_start_conversation" });
  expect(fault).toHaveBeenCalledOnce();
  expect(emit).not.toHaveBeenCalled();
});
it("starts speculative work on an early tool and cancels it on new evidence", async () => {
  const { bridge, sent, events } = setup();
  bridge.provider({ type: "user_started_speaking" });
  const call = { type: "tool_call", tool_call_id: "early", tool_name: "analyze", parameters: {} };
  bridge.provider(call);
  bridge.provider(call);
  await tick(210);
  expect(events.filter((e) => e.includes("analysisStart"))).toHaveLength(1);
  expect(sent.filter((e) => e.includes('"type":"tool_call_output"'))).toHaveLength(1);
  expect(sent.join()).not.toContain('"say"');
});
it("suppresses duplicate captions and does not lose corrections after wait", async () => {
  const { bridge, events, output } = setup();
  const text = { type: "input_text", language: "en", text: "Wait, actually I'll use a map" };
  bridge.provider(text);
  bridge.provider(text);
  await tick(400);
  expect(events.filter((e) => e.includes('"candidate"'))).toHaveLength(1);
  expect(output()).toHaveLength(1);
});
it("discards stale buffered turns and rejects a changed conversation id", () => {
  const { bridge, events, output } = setup();
  bridge.provider({ type: "assistant_started_speaking" });
  bridge.provider({ type: "audio_chunk_response", audio: "AAA=", text: "Thanks" });
  bridge.interrupt();
  bridge.provider({ type: "assistant_finished_speaking" });
  expect(output()).toHaveLength(0);
  bridge.provider({ type: "conversation_created", conversation_id: "another" });
  expect(events).toContain("fault");
});
it("holds advice from the moment Run begins until the aggregate arrives", async () => {
  const { bridge, play, output } = setup();
  await play([[800, 100]]);
  bridge.running(true);
  await play([
    [800, 500],
    [0, 400],
  ]);
  expect(output()).toHaveLength(0);
  bridge.running(false);
  bridge.update({ ...initial, run: { passed: 1, total: 1 } });
  await tick(220);
  expect(output()).toHaveLength(1);
  expect(output()[0]).toContain("latest run");
});
it("does not speak an old result between an endpoint and a delayed correction", async () => {
  const { bridge, play, output } = setup();
  await play([[400, 500]]);
  bridge.provider({ type: "user_started_speaking" });
  bridge.provider({ type: "user_finished_speaking" });
  expect(output()).toHaveLength(0);
  bridge.provider({ type: "input_text", language: "en", text: "actually a map" });
  await tick(220);
  expect(output()[0]).toContain("map");
});
it("ignores empty VAD turns, preserves a correction received before the interruption notice", async () => {
  const { bridge, events, output } = setup();
  bridge.provider({ type: "user_started_speaking" });
  bridge.provider({ type: "input_cancelled" });
  expect(events.join()).not.toContain("clear");
  bridge.provider({ type: "assistant_started_speaking" });
  bridge.provider({ type: "user_started_speaking" });
  bridge.provider({ type: "input_text", language: "en", text: "Actually a map" });
  bridge.provider({ type: "interrupted_response", text: "" });
  bridge.provider({ type: "user_finished_speaking" });
  await tick(201);
  expect(output()[0]).toContain("map");
});
it("fails closed on an unfinished provider turn", async () => {
  const { bridge, events } = setup();
  bridge.provider({ type: "assistant_started_speaking" });
  await tick(15001);
  expect(events).toContain("fault");
});
it("answers only documented public assumptions and wraps up briefly", async () => {
  const { bridge, output } = setup();
  bridge.update({
    ...initial,
    description: "You may assume that each input would have exactly one solution.",
  });
  bridge.provider({ type: "input_text", language: "en", text: "Is a solution guaranteed?" });
  await tick(210);
  expect(output()[0]).toContain("exactly one solution");
  bridge.provider({ type: "input_text", language: "en", text: "Can we wrap up?" });
  await tick(210);
  expect(output()[1]).toContain("Thanks");
});

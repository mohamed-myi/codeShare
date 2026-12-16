import type { VoiceContext } from "@codeshare/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CoachTransport } from "../coach.js";
import { connect } from "./flux.js";
import { localPeers } from "./offline.js";
import { authorized, command } from "./route.js";
import { parseTurn, stubCoach, Turns } from "./turns.js";

const initial: VoiceContext = {
  revision: 0,
  explanation: 0,
  title: "Two Sum",
  description: "Exactly one solution.",
  code: "def twoSum(nums, target): pass",
  run: null,
};
const frame = (event: string, transcript: string, turn_index = 0) =>
  JSON.stringify({
    type: "TurnInfo",
    event,
    transcript,
    turn_index,
    audio_window_end: 1,
    end_of_turn_confidence: 0.8,
  });
function setup(send: CoachTransport = stubCoach) {
  const speak = vi.fn(),
    cancel = vi.fn(),
    emit = vi.fn(),
    fail = vi.fn(),
    coach = vi.fn(send);
  const turns = new Turns({ initial, send: coach, speak, cancel, emit, fail });
  const say = (text: string, event = "EndOfTurn", id = 0) =>
    turns.receive(parseTurn(frame(event, text, id)));
  return { say, speak, cancel, emit, turns, coach, fail };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTimeAsync(201);
test("correction rewrites eager draft and ignores delayed final and duplicates", async () => {
  const { say, speak, coach, emit } = setup();
  say("I will try sorting", "Update");
  await tick();
  expect(coach).toHaveBeenCalledTimes(1);
  say("I will try sorting", "EagerEndOfTurn");
  await tick();
  expect(speak).not.toHaveBeenCalled();
  say("I will try sorting", "TurnResumed");
  say("Actually use a map", "Update");
  await tick();
  say("Actually use a map");
  say("Actually use a map");
  say("I will try sorting");
  await tick();
  expect(speak).toHaveBeenCalledTimes(1);
  expect(speak.mock.calls[0][0]).toMatch(/map/);
  expect(emit.mock.calls.filter(([m]) => m.kind === "caption")).toHaveLength(2);
});
test("pause holds a draft through three seconds", async () => {
  const { say, speak } = setup();
  say("I would start by", "EagerEndOfTurn");
  await vi.advanceTimersByTimeAsync(3000);
  expect(speak).not.toHaveBeenCalled();
  say("I would start by sorting");
  await tick();
  expect(speak).toHaveBeenCalledTimes(1);
});
test("quiet blocks edits for a minute and resumes on new speech", async () => {
  const { say, turns, coach, speak } = setup();
  say("Please be quiet for a minute");
  turns.update({ ...initial, revision: 1 });
  await vi.advanceTimersByTimeAsync(60000);
  expect(coach).not.toHaveBeenCalled();
  say("Use a map", "EndOfTurn", 1);
  await tick();
  expect(speak).toHaveBeenCalledOnce();
});
test("acknowledge does not interrupt", async () => {
  const { say, cancel } = setup();
  say("Use a map");
  await tick();
  cancel.mockClear();
  say("mm-hmm", "EndOfTurn", 1);
  expect(cancel).not.toHaveBeenCalled();
});
test("interrupt yields to wait, keeps correction and button cancels", async () => {
  const { say, cancel, turns, speak } = setup();
  say("Use sorting");
  await tick();
  cancel.mockClear();
  say("wait", "Update", 1);
  expect(cancel).toHaveBeenCalledOnce();
  say("wait I changed to a map", "EndOfTurn", 1);
  await tick();
  expect(speak.mock.calls[1][0]).toMatch(/map/);
  turns.interrupt();
  expect(cancel).toHaveBeenCalledTimes(2);
});
test("edit cancels immediately, run wins reverse completion", async () => {
  const jobs: Array<(text: string) => void> = [];
  const { say, turns, speak, coach } = setup(() => new Promise((resolve) => jobs.push(resolve)));
  say("Use sorting");
  await vi.advanceTimersByTimeAsync(2000);
  turns.update({ ...initial, revision: 1 });
  expect(coach.mock.calls[0][1].aborted).toBe(true);
  await tick();
  turns.update({ ...initial, revision: 2 });
  turns.update({ ...initial, revision: 2, run: { passed: 1, total: 2 } });
  await tick();
  expect(jobs).toHaveLength(3);
  jobs.reverse().forEach((resolve, i) => {
    resolve("Which run " + i + "?");
  });
  await tick();
  expect(speak.mock.calls.map(([text]) => text)).toEqual(["Which run 0?"]);
});
test("identifier keeps notation", async () => {
  const { say, speak } = setup();
  say("seen_ids costs O(n log n)");
  await tick();
  expect(speak.mock.calls[0][0]).toMatch(/seen_ids.*O\(n log n\)/);
});
test("clarify uses only public constraints", async () => {
  const { say, speak } = setup();
  say("Can you clarify the constraints?");
  await tick();
  expect(speak.mock.calls[0][0]).toContain("Exactly one solution");
});
test("reject malformed and cross-room requests", () => {
  expect(() => parseTurn("{}")).toThrow();
  expect(
    command.safeParse({ kind: "pcm", id: crypto.randomUUID(), data: Buffer.alloc(4) }).success,
  ).toBe(false);
  const seat = { socketId: "a", hasLeft: false };
  const room = {
    roomCode: "r",
    mode: "collaboration",
    users: [seat],
    problemId: "two",
    interviewerEnabled: false,
    isEditorResetPending: false,
  };
  const scope = {
    roomCode: "r",
    socketId: "a",
    problemId: "two",
    origin: "http://localhost",
    allowed: ["http://localhost"],
  };
  expect(authorized(scope, room)).toBe(true);
  expect(authorized({ ...scope, origin: "https://bad.example" }, room)).toBe(false);
  expect(authorized({ ...scope, roomCode: "s" }, room)).toBe(false);
  expect(authorized(scope, { ...room, users: [seat, seat] })).toBe(false);
});
test.each([
  "listen",
  "speak",
] as const)("real framed peers handle late audio, %s disconnect and retry", async (path) => {
  vi.useRealTimers();
  const local = await localPeers("correction");
  const abort = new AbortController();
  const fail = vi.fn(),
    audio = vi.fn(),
    receive = vi.fn();
  const open = () =>
    connect({ dial: local.dial, signal: abort.signal, fail, audio, receive, done: vi.fn() });
  try {
    const pair = await open();
    for (let i = 0; i < 20; i++) pair.input(Buffer.alloc(2560, 32));
    await vi.waitFor(() => expect(receive).toHaveBeenCalled());
    pair.speak("Which map?");
    await vi.waitFor(() => expect(audio).toHaveBeenCalled());
    pair.cancel();
    audio.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(audio).not.toHaveBeenCalled();
    local.drop(path);
    await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
    pair.close();
    (await open()).close();
  } finally {
    abort.abort();
    local.close();
  }
});
test("abort and timeout during open clean up both sockets", async () => {
  vi.useRealTimers();
  const local = await localPeers("pause");
  try {
    for (const timeout of [false, true]) {
      const abort = new AbortController();
      const opening = connect({
        dial: (path) => {
          const ws = local.dial(path);
          ws.on("open", () => ws.pause());
          return ws;
        },
        signal: abort.signal,
        fail: vi.fn(),
        audio: vi.fn(),
        receive: vi.fn(),
        done: vi.fn(),
        timeout: 30,
      });
      if (!timeout) abort.abort();
      await expect(opening).rejects.toThrow();
    }
  } finally {
    local.close();
  }
});

test("a rewritten partial cannot be revived by an older final", async () => {
  const { say, turns, speak } = setup();
  say("I prefer sorting", "Update");
  await tick();
  const current = parseTurn(frame("Update", "Actually use a map"));
  turns.receive({ ...current, audio_window_end: 2 });
  await tick();
  say("I prefer sorting");
  await tick();
  expect(speak).not.toHaveBeenCalled();
  turns.receive({ ...current, audio_window_end: 3, event: "EndOfTurn" });
  expect(speak.mock.calls[0][0]).toMatch(/map/);
});
test("interrupted answers stay out of the next request while heard answers remain", async () => {
  const { say, turns, coach } = setup();
  say("Use a map");
  await tick();
  turns.interrupt();
  say("Sort first", "EndOfTurn", 1);
  await tick();
  turns.heard();
  say("Try again", "EndOfTurn", 2);
  await tick();
  const payload = coach.mock.calls[2][0].messages[1].content;
  expect(payload).toContain("What changes");
  expect(payload).not.toContain("entry in your map");
});
test("a provisional analysis must not play on an empty final or rewritten backchannel", async () => {
  for (const final of ["", "mm-hmm"]) {
    const { say, speak } = setup();
    say("I prefer sorting", "Update");
    await vi.advanceTimersByTimeAsync(100);
    say(final);
    await tick();
    expect(speak).not.toHaveBeenCalled();
  }
});
test("a stop request on a new turn prevents restarting the old draft after an edit", async () => {
  const { say, turns, speak } = setup();
  say("Use a map", "Update");
  await tick();
  say("stop", "EndOfTurn", 1);
  turns.update({ ...initial, revision: 1 });
  await tick();
  expect(speak).not.toHaveBeenCalled();
});

test("stub diagnostics separate recognition endpoint, analysis and first synthesis bytes", async () => {
  vi.useRealTimers();
  const local = await localPeers("correction");
  const abort = new AbortController();
  const fail = vi.fn();
  const now = () => performance.now();
  const coachMs: number[] = [];
  let analysis = 0,
    synthesis = 0,
    endpoint = 0,
    first = 0;
  const turns = new Turns({
    initial,
    send: stubCoach,
    fail,
    emit: (event) => {
      if (event.kind === "analysisStart") analysis = now();
      if (event.kind === "analysisEnd") coachMs.push(now() - analysis);
    },
    speak: (text) => {
      synthesis = now();
      pair.speak(text);
    },
    cancel: () => pair.cancel(),
  });
  const pair = await connect({
    dial: local.dial,
    signal: abort.signal,
    fail,
    done: () => turns.heard(),
    receive: (info) => {
      if (info.event === "EndOfTurn") endpoint = now();
      turns.receive(info);
    },
    audio: () => {
      first ||= now();
    },
  });
  try {
    const start = now();
    for (let frame = 0; frame < 25; frame++) {
      const data = Buffer.alloc(2560);
      for (let i = 0; i < 1280; i++) {
        const sample = frame * 1280 + i;
        if (sample < 24000)
          data.writeInt16LE(Math.round(7000 * Math.sin((sample * Math.PI) / 40)), 2 * i);
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, start + 80 * (frame + 1) - now())),
      );
      pair.input(data);
    }
    await vi.waitFor(() => expect(first).toBeGreaterThan(synthesis));
    expect(synthesis).toBeGreaterThanOrEqual(endpoint);
    expect(coachMs.length).toBeGreaterThanOrEqual(2);
    expect(fail).not.toHaveBeenCalled();
    console.info(
      "cascade stub timing (ms)",
      JSON.stringify({
        endpoint: Math.round(endpoint - start - 1500),
        coach: coachMs.map((t) => Number(t.toFixed(2))),
        synthesis: Math.round(first - synthesis),
      }),
    );
  } finally {
    turns.interrupt();
    abort.abort();
    local.close();
  }
}, 10000);

test("quiet endpoint follows resumed input even after a delayed replay", async () => {
  vi.useRealTimers();
  const local = await localPeers("quiet");
  const abort = new AbortController();
  const receive = vi.fn(),
    fail = vi.fn();
  try {
    const pair = await connect({
      dial: local.dial,
      signal: abort.signal,
      receive,
      fail,
      audio: vi.fn(),
      done: vi.fn(),
    });
    const silence = Buffer.alloc(2560),
      voice = Buffer.alloc(2560, 32);
    for (let i = 1; i <= 830; i++) {
      pair.input(i <= 19 || (i >= 810 && i <= 822) ? voice : silence);
      if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await vi.waitFor(() =>
      expect(receive).toHaveBeenCalledWith(
        expect.objectContaining({ turn_index: 1, event: "EndOfTurn" }),
      ),
    );
    expect(fail).not.toHaveBeenCalled();
  } finally {
    abort.abort();
    local.close();
  }
});

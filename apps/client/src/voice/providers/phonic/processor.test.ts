import { voicePolicy } from "@codeshare/shared";
import { afterEach, expect, it, vi } from "vitest";
import create from "./driver.ts";

interface Processor {
  port: { onmessage: ({ data }: { data: unknown }) => void };
  process: (input: Float32Array[][], output: Float32Array[][]) => boolean;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function graph() {
  vi.resetModules();
  const events: unknown[] = [];
  let processor: Processor | undefined;
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = { postMessage: (event: unknown) => events.push(structuredClone(event)) };
    },
  );
  vi.stubGlobal("registerProcessor", (_: string, ctor: new () => Processor) => {
    processor = new ctor();
  });
  await import("./processor.ts");
  const send = (data: unknown) => processor?.port.onmessage({ data });
  send("start");
  function render(level: number) {
    const output = new Float32Array(320);
    processor?.process([[new Float32Array(320).fill(level)]], [[output]]);
    return output;
  }
  return { render, events, send };
}
it("uses two voiced frames and ten quiet, keeps capturing while clearing playback", async () => {
  const { render, send, events } = await graph();
  render(0.02);
  expect(events).not.toContain("speechStart");
  render(0.02);
  expect(events).toContain("speechStart");
  send({ pcm: new Int16Array(16000).fill(3000), generation: 0, answer: true });
  expect(events).not.toContainEqual({ generation: 0, answer: true });
  expect(render(0.014)[0]).toBeGreaterThan(0);
  expect(events).toContainEqual({ generation: 0, answer: true });
  send("clear");
  expect(render(0.014)[0]).toBe(0);
  expect(events).toContain("silenced");
  send(true);
  for (let i = 0; i < 7; i++) render(0.3);
  expect(events).not.toContain("speechEnd");
  render(0.3);
  expect(events).toContain("speechEnd");
  expect(Array.from(events.at(-1) as Int16Array)).toEqual(Array(320).fill(0));
});
it("bounds input under main thread stalls", async () => {
  const { render, events } = await graph();
  for (let i = 0; i < 30; i++) render(0);
  expect(events).toContain("fault");
});
it("rejects playback overflow and never marks silent buffers audible", async () => {
  const { send, render, events } = await graph();
  const silence = { pcm: new Int16Array(640), generation: 0, answer: true };
  send(silence);
  render(0);
  expect(events).not.toContainEqual({ generation: 0, answer: true });
  send(silence);
  send(silence);
  expect(events).toContain("fault");
});
it("aborts while waiting for permission, ignores late completion and closes on timeout", async () => {
  vi.useFakeTimers();
  const close = vi.fn(),
    emit = vi.fn();
  vi.stubGlobal(
    "AudioContext",
    class {
      audioWorklet = { addModule: async () => {} };
      resume = async () => {};
      close = close;
    },
  );
  const driver = create({ live: false, ticket: () => new Promise(() => {}) });
  const abort = new AbortController();
  const input = {
    stream: { getAudioTracks: () => [{}] } as MediaStream,
    signal: abort.signal,
    policy: voicePolicy,
    initial: { title: "Test", code: "", description: "", run: null, revision: 0, explanation: 0 },
    emit,
  };
  const first = driver.open(input);
  abort.abort();
  await expect(first).rejects.toThrow();
  expect(emit).not.toHaveBeenCalled();
  const second = expect(
    driver.open({ ...input, signal: new AbortController().signal }),
  ).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(16000);
  await second;
  expect(emit).toHaveBeenCalledExactlyOnceWith({ kind: "fault" });
  expect(close).toHaveBeenCalledTimes(2);
});

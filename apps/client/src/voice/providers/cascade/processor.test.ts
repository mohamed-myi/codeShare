import { voicePolicy } from "@codeshare/shared";
import { expect, test, vi } from "vitest";
import factory from "./driver.ts";

interface Processor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  port: { onmessage: (message: { data: unknown }) => void };
}
async function worklet() {
  vi.resetModules();
  const events: { kind: string; data?: ArrayBuffer }[] = [];
  let processor: Processor;
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = {
        postMessage: (event: { kind: string }) => {
          events.push(structuredClone(event));
        },
      };
    },
  );
  vi.stubGlobal("registerProcessor", (_: string, ctor: new () => Processor) => {
    processor = new ctor();
  });
  await import("./processor.ts");
  function send(kind: string, fields: object = {}) {
    processor.port.onmessage({ data: { kind, ...fields } });
  }
  function render(length: number, value = 0) {
    const out = new Float32Array(length);
    processor.process([[new Float32Array(length).fill(value)]], [[out]]);
    return out;
  }
  send("ready");
  return { render, send, events, kinds: () => events.map((e) => e.kind) };
}
test("render detects exact voiced and quiet thresholds, and emits no audible mark for packets or silence", async () => {
  const { render, send, kinds } = await worklet();
  render(320, 0.02);
  expect(kinds()).not.toContain("speechStart");
  render(320, 0.02);
  expect(kinds()).toContain("speechStart");
  render(9 * 320);
  expect(kinds()).not.toContain("speechEnd");
  render(320);
  expect(kinds()).toContain("speechEnd");
  send("begin", { output: 1 });
  send("audio", { data: new Int16Array([0, 0, 8192, 8192]).buffer });
  render(2);
  expect(kinds()).not.toContain("sound");
  expect(render(1)[0]).toBe(0.25);
  expect(kinds().at(-1)).toBe("sound");
  send("clear");
  expect(kinds().at(-1)).toBe("silenced");
  expect(render(1)[0]).toBe(0);
});
test("mute scrubs a partial packet, keeps capture running and fails closed on missing credit", async () => {
  const { render, send, events, kinds } = await worklet();
  render(640, 0.5);
  send("mute", { muted: true });
  render(640, 0.5);
  expect(new Int16Array(events.find((e) => e.kind === "pcm")?.data ?? new ArrayBuffer(0))).toEqual(
    new Int16Array(1280),
  );
  for (let i = 0; i < 12; i++) render(1280);
  expect(kinds().at(-1)).toBe("fault");
});
test("playback overflow clears queued output", async () => {
  const { render, send, kinds } = await worklet();
  send("audio", { data: new Int16Array(128001).fill(1000).buffer });
  expect(kinds().at(-1)).toBe("fault");
  expect(render(1)[0]).toBe(0);
});
test("offline factory needs a supplied stream and active session, no implicit microphone", async () => {
  const driver = factory();
  const emit = vi.fn();
  expect(driver.needsMic).toBe(true);
  await expect(
    driver.open({
      stream: null,
      signal: new AbortController().signal,
      emit,
      policy: voicePolicy,
      initial: {
        title: "Two Sum",
        description: "",
        code: "",
        run: null,
        revision: 0,
        explanation: 0,
      },
    }),
  ).rejects.toThrow();
  expect(emit).toHaveBeenCalledExactlyOnceWith({ kind: "fault" });
  driver.close();
});

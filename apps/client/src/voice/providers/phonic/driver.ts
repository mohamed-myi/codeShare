import { type VoiceContext, voiceSignal } from "@codeshare/shared";
import { z } from "zod";
import { getRealtimeWsBase } from "../../../lib/realtimeUrl.ts";
import type { Factory, VoiceInput } from "../../driver.ts";
import processor from "./processor.ts?worker&url";

const envelope = z.strictObject({
  seq: z.number().int().nonnegative(),
  event: z.union([
    z.strictObject({ kind: z.enum(["ready", "clear"]) }),
    z.strictObject({
      kind: z.literal("audio"),
      audio: z.string().min(4).max(426668),
      text: z.string().min(1).max(4096),
      answer: z.boolean(),
    }),
    voiceSignal,
  ]),
});

function snapshot(context: VoiceContext) {
  // Candidate captions already advanced the server's explanation counter.
  return JSON.stringify({ ...context, explanation: 0 });
}

const create: Factory = (settings) => {
  let stop = () => {};
  let control: ((message: object) => void) | undefined;
  let port: MessagePort | undefined;
  let previous = "";
  function open(input: VoiceInput) {
    stop();
    const { signal, emit, stream, initial } = input;
    return new Promise<void>((resolve, reject) => {
      let context: AudioContext | undefined,
        node: AudioWorkletNode | undefined,
        ws: WebSocket | undefined;
      let seq = 0,
        generation = 0,
        closed = false,
        ready = false;
      const timeout = setTimeout(fail, 15000);
      function close() {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", close);
        clearTimeout(timeout);
        control = undefined;
        port = undefined;
        ws?.close();
        node?.port.close();
        node?.disconnect();
        void context?.close();
        reject(new Error("Voice connection closed"));
      }
      function fail() {
        if (closed) return;
        close();
        emit({ kind: "fault" });
      }
      stop = close;
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted) return close();
      function clear() {
        generation++;
        node?.port.postMessage("clear");
      }
      function send(data: string | ArrayBuffer) {
        if (closed) return;
        if (ws?.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64000) return fail();
        ws.send(data);
      }
      function rendered({ data }: MessageEvent) {
        if (closed) return;
        if (data instanceof Int16Array) {
          node?.port.postMessage("ack");
          send(data.buffer as ArrayBuffer);
        } else if (data === "fault") fail();
        else if (typeof data === "string") emit({ kind: data });
        else if (data.generation === generation) {
          emit({ kind: "sound" });
          if (data.answer) emit({ kind: "answer" });
        }
      }
      function receive({ data }: MessageEvent) {
        if (closed) return;
        try {
          if (typeof data !== "string" || data.length > 500000) return fail();
          const { seq: version, event } = envelope.parse(JSON.parse(data));
          if (event.kind === "ready") {
            if (ready || !node || context?.state !== "running") return fail();
            ready = true;
            clearTimeout(timeout);
            port = node.port;
            previous = snapshot(initial);
            control = (message) => {
              clear();
              seq++;
              send(JSON.stringify(message));
            };
            port.postMessage("start");
            resolve();
          } else if (!ready || version > seq) return fail();
          else if (event.kind === "clear") clear();
          else if (event.kind === "audio") {
            if (version !== seq) return emit({ kind: "discarded" });
            const binary = atob(event.audio);
            if (
              binary.length % 2 ||
              !binary.length ||
              binary.length > 320000 ||
              btoa(binary) !== event.audio
            )
              return fail();
            const pcm = new Int16Array(Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer);
            emit({ kind: "caption", speaker: "agent", text: event.text });
            node?.port.postMessage({ pcm, generation, answer: event.answer }, [pcm.buffer]);
          } else emit(event);
        } catch {
          fail();
        }
      }
      async function connect() {
        if (!stream?.getAudioTracks().length || !settings) return fail();
        context = new AudioContext({ sampleRate: 16000 });
        const [ticket] = await Promise.all([
          settings.ticket(),
          context.resume(),
          context.audioWorklet.addModule(processor),
        ]);
        if (closed) return;
        if (!z.uuid().safeParse(ticket).success || context.sampleRate !== 16000) return fail();
        node = new AudioWorkletNode(context, "phonic", {
          channelCount: 1,
          channelCountMode: "explicit",
          outputChannelCount: [1],
        });
        node.onprocessorerror = fail;
        node.port.onmessage = rendered;
        context.createMediaStreamSource(stream).connect(node).connect(context.destination);
        context.onstatechange = () => {
          if (context?.state !== "running") fail();
        };
        ws = new WebSocket(`${getRealtimeWsBase()}/ws/phonic`);
        ws.onopen = () => send(JSON.stringify({ ticket, live: settings?.live, initial }));
        ws.onmessage = receive;
        ws.onerror = ws.onclose = fail;
      }
      void connect().catch(fail);
    });
  }
  return {
    id: "phonic",
    label: "Phonic 1.1",
    needsMic: true,
    open,
    running: (active) => control?.({ kind: "running", active }),
    mute: (muted) => port?.postMessage(muted),
    interrupt: () => control?.({ kind: "interrupt" }),
    update(context) {
      const key = snapshot(context);
      if (key === previous) return;
      previous = key;
      control?.({ kind: "update", context });
    },
    close: () => stop(),
  };
};
export default create;

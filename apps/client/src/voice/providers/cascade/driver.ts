import { type VoiceContext, voiceContext, voiceSignal } from "@codeshare/shared";
import { z } from "zod";
import type { Factory, VoiceInput } from "../../driver.ts";
import processor from "./processor.ts?worker&url";

const count = z.int().nonnegative();
const output = { output: count, epoch: count };
const reply = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["ready", "ack", "fault"]) }),
  z.object({ kind: z.literal("signal"), event: voiceSignal }),
  z.object({ kind: z.literal("clear"), output: count }),
  z.object({
    kind: z.literal("begin"),
    ...output,
    substantive: z.boolean(),
    text: z.string().min(1).max(4096),
  }),
  z.object({
    kind: z.literal("audio"),
    ...output,
    data: z
      .instanceof(ArrayBuffer)
      .refine((b) => b.byteLength > 0 && b.byteLength <= 8192 && b.byteLength % 2 === 0),
  }),
  z.object({ kind: z.literal("done"), ...output }),
]);

const factory: Factory = (setup) => {
  let id = "";
  let substantive = false;
  const socket = setup?.socket;
  let audio: AudioContext | undefined,
    node: AudioWorkletNode | undefined,
    source: MediaStreamAudioSourceNode | undefined;
  let seq = 0,
    epoch = 0,
    output = 0,
    text = "",
    snapshot = "";
  let input: VoiceInput | undefined;
  let ready = false,
    closed = false,
    started = false,
    muted = false;
  let rejectOpen: ((error: Error) => void) | undefined;
  let resolveOpen: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  function send(message: object) {
    if (!socket?.connected) throw Error();
    socket.emit("cascade", { id, seq: seq++, ...message });
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    input?.signal.removeEventListener("abort", close);
    socket?.off("cascade:reply", receive).off("disconnect", fault);
    if (socket?.connected && started) send({ kind: "stop" });
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    if (audio && audio.state !== "closed") void audio.close();
    rejectOpen?.(Error("Cascade stopped"));
    input = undefined;
    snapshot = "";
    text = "";
    node = undefined;
    source = undefined;
    audio = undefined;
  }
  function fault() {
    if (closed) return;
    const emit = input?.emit;
    close();
    emit?.({ kind: "fault" });
  }
  function clear() {
    output = 0;
    node?.port.postMessage({ kind: "clear" });
  }
  function update(next: VoiceContext) {
    if (closed) return;
    const value = JSON.stringify(voiceContext.parse(next));
    if (snapshot === value) return;
    if (snapshot) {
      epoch++;
      clear();
    }
    snapshot = value;
    const bytes = new TextEncoder().encode(value);
    for (let i = 0; i < bytes.length; i += 8192)
      send({
        kind: "snapshot",
        epoch,
        last: i + 8192 >= bytes.length,
        data: bytes.slice(i, i + 8192).buffer,
      });
  }
  function receive(raw: unknown) {
    if (closed || !raw || typeof raw !== "object" || !("id" in raw) || raw.id !== id) return;
    try {
      const msg = reply.parse(raw);
      if (msg.kind === "fault") return fault();
      if (msg.kind === "ready") {
        if (ready) throw Error();
        ready = true;
        clearTimeout(timeout);
        node?.port.postMessage(msg);
        resolveOpen?.();
        return;
      }
      if (!ready) throw Error();
      if (msg.kind === "signal") input?.emit(msg.event);
      else if (msg.kind === "ack") node?.port.postMessage(msg);
      else if (msg.kind === "clear") {
        if (msg.output === output) clear();
      } else if ("epoch" in msg && msg.epoch === epoch) {
        if (msg.kind === "begin") {
          if (output) throw Error();
          output = msg.output;
          text = msg.text;
          substantive = msg.substantive;
        }
        if (msg.output === output) node?.port.postMessage(msg);
      }
    } catch {
      fault();
    }
  }
  function onAudio({ data }: MessageEvent) {
    if (closed || !input) return;
    try {
      switch (data.kind) {
        case "initialized":
          if (!setup || started) throw Error();
          started = true;
          send({
            kind: "start",
            scenario: setup.scenario,
            problemId: setup.problemId,
            live: setup.live,
          });
          update(input.initial);
          break;
        case "pcm":
          send({ kind: "pcm", data: muted ? new ArrayBuffer(2560) : data.data });
          break;
        case "speechStart":
        case "speechEnd":
          input.emit({ kind: data.kind });
          break;
        case "sound":
          if (data.output !== output) return;
          input.emit({ kind: "sound" });
          if (substantive) input.emit({ kind: "answer" });
          input.emit({ kind: "caption", speaker: "agent", text });
          break;
        case "silenced":
          input.emit({ kind: "silenced" });
          if (data.heard && data.output === output) {
            send({ kind: "heard", output });
            output = 0;
          }
          break;
        default:
          fault();
      }
    } catch {
      fault();
    }
  }
  async function initialize(i: VoiceInput) {
    if (!i.stream || !socket?.connected || i.signal.aborted) throw Error();
    i.signal.addEventListener("abort", close, { once: true });
    socket.on("cascade:reply", receive).on("disconnect", fault);
    audio = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
    await Promise.all([audio.resume(), audio.audioWorklet.addModule(processor)]);
    if (closed) return;
    if (audio.state !== "running" || audio.sampleRate !== 16000) throw Error();
    source = audio.createMediaStreamSource(i.stream);
    node = new AudioWorkletNode(audio, "cascade", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
    });
    node.onprocessorerror = fault;
    node.port.onmessage = onAudio;
    source.connect(node).connect(audio.destination);
  }
  return {
    id: "cascade",
    label: "Streaming cascade",
    needsMic: true,
    open(i) {
      return new Promise<void>((resolve, reject) => {
        if (closed || input) {
          reject(Error("Invalid session"));
          return;
        }
        id = crypto.randomUUID();
        input = i;
        rejectOpen = reject;
        resolveOpen = resolve;
        timeout = setTimeout(fault, 15000);
        void initialize(i).catch(fault);
      });
    },
    update,
    close,
    mute(value) {
      muted = value;
      node?.port.postMessage({ kind: "mute", muted });
    },
    interrupt() {
      if (!ready || closed) return;
      clear();
      send({ kind: "interrupt", epoch: ++epoch });
    },
  };
};
export default factory;

import { type VoiceContext, voiceContext, voiceSignal } from "@codeshare/shared";
import { z } from "zod";
import type { Factory, VoiceInput } from "../../driver.ts";
import type { LabOptions } from "../../VoiceLab.tsx";
import { Energy } from "./energy.ts";
import meterUrl from "./meter.js?url";
import { gathered, LocalPeer, monitor, watch } from "./peer.ts";

const envelope = z.object({ id: z.uuid(), data: z.object({ kind: z.string() }).passthrough() });
const permit = voiceContext.pick({ revision: true, explanation: true, run: true }).extend({
  kind: z.literal("permit"),
  epoch: z.number().int(),
  text: z.string().min(1).max(4096),
});
const sdp = z.string().startsWith("v=0").max(65536);
const header = z.object({ type: z.string().min(1).max(128) });
type Input = VoiceInput & { lab?: LabOptions };
const create = (lab?: LabOptions): ReturnType<Factory> => {
  let trial: Connection | undefined;
  return {
    id: "gpt-live",
    label: "GPT-Live 1.1",
    needsMic: true,
    async open(input) {
      if (trial) throw Error("Already open");
      const opening = new Connection({ ...input, lab });
      trial = opening;
      try {
        await opening.open();
      } catch {
        opening.close();
        if (trial === opening) trial = undefined;
        throw Error("Voice unavailable");
      }
    },
    mute: (muted) => trial?.mute(muted),
    interrupt: () => trial?.interrupt(),
    update: (next) => trial?.update(next),
    close() {
      trial?.close();
      trial = undefined;
    },
  };
};
export default create;

class Connection {
  private id = crypto.randomUUID();
  private input: Input;
  private abort = new AbortController();
  private context: VoiceContext;
  private audio?: AudioContext;
  private pc?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private local?: LocalPeer;
  private gate?: GainNode;
  private remote?: HTMLAudioElement;
  private playing = false;
  private permitted = false;
  private quiet = 0;
  private drain = 0;
  private playout?: ReturnType<typeof setTimeout>;
  private epoch = 0;
  private started = false;
  private connected = false;
  private trackReady = false;
  private requested = false;
  private sent = false;
  private timer?: ReturnType<typeof setTimeout>;
  private resolve?: () => void;
  private reject?: (e: Error) => void;
  constructor(input: Input) {
    this.input = input;
    this.context = voiceContext.parse(input.initial);
  }
  private get closed() {
    return this.abort.signal.aborted;
  }
  private fail = () => {
    if (this.closed) return;
    this.close();
    this.input.emit({ kind: "fault" });
  };
  private send(data: object) {
    const socket = this.input.lab?.socket;
    if (this.closed) return;
    if (!socket?.connected || socket.io.engine.writeBuffer.length > 650) {
      this.fail();
      return;
    }
    const body = JSON.stringify(data);
    if (body.length > 1280000) {
      this.fail();
      return;
    }
    for (let i = 0; i < body.length; i += 2000)
      socket.emit("gpt-live", {
        id: this.id,
        part: body.slice(i, i + 2000),
        index: i / 2000,
        last: i + 2000 >= body.length,
      });
  }
  async open() {
    const { stream, lab, signal } = this.input;
    signal.throwIfAborted();
    if (!stream || !lab?.socket?.connected || stream.getAudioTracks().length !== 1)
      throw Error("No audio session");
    const track = stream.getAudioTracks()[0];
    if (track.readyState !== "live") throw Error("Ended");
    const ready = new Promise<void>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    signal.addEventListener("abort", this.close, { once: true });
    this.timer = setTimeout(this.fail, 18000);
    lab.socket.on("disconnect", this.fail).on("gpt-live:reply", this.receive);
    watch(track, this.fail);
    void this.setup({ track, stream, lab }).catch(this.fail);
    await ready;
  }
  private async setup({
    track,
    stream,
    lab,
  }: {
    track: MediaStreamTrack;
    stream: MediaStream;
    lab: LabOptions;
  }) {
    const audio = new AudioContext();
    this.audio = audio;
    await Promise.all([audio.resume(), audio.audioWorklet.addModule(meterUrl)]);
    this.abort.signal.throwIfAborted();
    if (audio.state !== "running") throw Error();
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this.fail();
      if (pc.connectionState === "connected") {
        this.connected = true;
        this.check();
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (["failed", "disconnected"].includes(pc.iceConnectionState)) this.fail();
    };
    pc.ontrack = (e) => {
      void this.output(e.track).catch(this.fail);
    };
    pc.addTrack(track, stream);
    const channel = pc.createDataChannel("oai-events");
    this.channel = channel;
    channel.onerror = this.fail;
    channel.onclose = this.fail;
    channel.onmessage = this.message;
    const energy = new Energy((active) => {
      if (active) this.epoch++;
      this.input.emit({ kind: active ? "speechStart" : "speechEnd" });
      this.send({ kind: "speech", active });
    });
    const meter = monitor(audio, (rms) => {
      if (this.closed || !this.requested) return;
      if (!Number.isFinite(rms)) this.fail();
      else energy.frame(rms);
    });
    const silent = audio.createGain();
    silent.gain.value = 0;
    audio.createMediaStreamSource(stream).connect(meter).connect(silent).connect(audio.destination);
    if (!lab.live)
      this.local = new LocalPeer({
        context: audio,
        signal: this.abort.signal,
        scenario: lab.scenario,
        fail: this.fail,
      });
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, this.abort.signal);
    this.abort.signal.throwIfAborted();
    this.sent = true;
    this.send({
      kind: "open",
      live: lab.live,
      initial: this.context,
      sdp: sdp.parse(pc.localDescription?.sdp),
    });
  }
  private async output(track: MediaStreamTrack) {
    const audio = this.audio;
    if (this.closed || !audio) return;
    if (this.gate || track.kind !== "audio") throw Error();
    watch(track, this.fail);
    const stream = new MediaStream([track]);
    const element = new Audio();
    this.remote = element;
    element.muted = true;
    element.srcObject = stream;
    const gate = audio.createGain();
    this.gate = gate;
    gate.gain.value = 0;
    const meter = monitor(audio, this.frame);
    const source = audio.createMediaStreamSource(stream);
    source.connect(gate).connect(meter).connect(audio.destination);
    // Observe the muted path too. Never reopen on a still-playing cancelled answer.
    const silent = audio.createGain();
    silent.gain.value = 0;
    source
      .connect(
        monitor(audio, (rms) => {
          if (!Number.isFinite(rms)) {
            this.fail();
            return;
          }
          if (!this.closed && !this.permitted)
            this.drain = rms > 0.001 ? 10 : Math.max(0, this.drain - 1);
        }),
      )
      .connect(silent)
      .connect(audio.destination);
    await element.play();
    if (this.closed) return;
    this.trackReady = true;
    this.check();
  }
  private frame = (rms: number) => {
    if (this.closed) return;
    if (!Number.isFinite(rms)) {
      this.fail();
      return;
    }
    if (rms > 0.001 && this.permitted) {
      this.quiet = 0;
      if (!this.playing) {
        this.playing = true;
        this.input.emit({ kind: "sound" });
        // WebRTC has no word alignment. Fixture tones measure sound only.
      }
    } else if (this.playing && rms <= 0.001 && ++this.quiet >= (this.permitted ? 10 : 1)) {
      this.playing = false;
      this.input.emit({ kind: "silenced" });
      if (this.permitted) this.cut();
    }
  };
  private check() {
    if (
      this.closed ||
      this.requested ||
      !this.connected ||
      !this.started ||
      !this.trackReady ||
      this.channel?.readyState !== "open"
    )
      return;
    this.requested = true;
    this.send({ kind: "ready" });
  }
  private message = (e: MessageEvent) => {
    if (this.closed) return;
    try {
      if (typeof e.data !== "string" || e.data.length > 131072) throw Error();
      const event = JSON.parse(e.data);
      const { type } = header.parse(event);
      if (type === "session.started") {
        this.started = true;
        this.check();
      } else if (type === "error" || type === "session.closed") this.fail();
      else if (this.local) this.send({ kind: "fixture", event });
    } catch {
      this.fail();
    }
  };
  private receive = (raw: unknown) => {
    if (this.closed) return;
    try {
      const { id, data } = envelope.parse(raw);
      if (id !== this.id) return;
      switch (data.kind) {
        case "answerSdp": {
          const pc = this.pc;
          if (!pc || pc.signalingState !== "have-local-offer") throw Error();
          const result = this.local
            ? this.local.answer(sdp.parse(pc.localDescription?.sdp))
            : Promise.resolve(data.sdp);
          void result
            .then((value) => pc.setRemoteDescription({ type: "answer", sdp: sdp.parse(value) }))
            .catch(this.fail);
          break;
        }
        case "ready":
          if (!this.requested) throw Error();
          clearTimeout(this.timer);
          this.resolve?.();
          break;
        case "cut":
          this.cut();
          break;
        case "permit": {
          const p = permit.parse(data);
          const { revision, explanation, run } = this.context;
          if (
            p.epoch !== this.epoch ||
            p.revision !== revision ||
            p.explanation !== explanation ||
            JSON.stringify(p.run) !== JSON.stringify(run)
          )
            return;
          if (!this.gate || this.permitted || this.drain > 0) throw Error();
          this.playout = setTimeout(this.fail, 20000);
          this.permitted = true;
          this.gate.gain.value = 1;
          this.local?.play();
          if (this.local) this.input.emit({ kind: "caption", speaker: "agent", text: p.text });
          break;
        }
        default:
          this.input.emit(voiceSignal.parse(data));
      }
    } catch {
      this.fail();
    }
  };
  private cut() {
    clearTimeout(this.playout);
    if (this.permitted) this.drain = 10;
    this.permitted = false;
    if (this.gate) this.gate.gain.value = 0;
    this.local?.cut();
  }
  update(next: VoiceContext) {
    if (this.closed) return;
    const ctx = voiceContext.parse(next);
    if (JSON.stringify(ctx) === JSON.stringify(this.context)) return;
    const changed =
      ctx.revision !== this.context.revision ||
      JSON.stringify(ctx.run) !== JSON.stringify(this.context.run);
    if (changed) this.cut();
    this.context = ctx;
    this.send({ kind: "update", context: ctx });
    if (changed && ctx.run) this.local?.delegate();
  }
  interrupt() {
    if (this.closed) return;
    this.epoch++;
    this.cut();
    this.send({ kind: "interrupt" });
  }
  mute(muted: boolean) {
    if (this.closed) return;
    for (const track of this.input.stream?.getAudioTracks() ?? []) track.enabled = !muted;
    if (!this.local && this.channel?.readyState === "open")
      this.channel.send(
        JSON.stringify({
          type: muted ? "session.input_audio.mute" : "session.input_audio.unmute",
          event_id: crypto.randomUUID(),
        }),
      );
  }
  close = () => {
    if (this.closed) return;
    const socket = this.input.lab?.socket;
    this.abort.abort();
    this.input.signal.removeEventListener("abort", this.close);
    clearTimeout(this.timer);
    socket?.off("disconnect", this.fail).off("gpt-live:reply", this.receive);
    if (this.sent && socket?.connected)
      socket.emit("gpt-live", { id: this.id, index: 0, last: true, part: '{"kind":"stop"}' });
    this.reject?.(Error("Closed"));
    this.cut();
    if (this.remote) {
      this.remote.pause();
      this.remote.srcObject = null;
    }
    this.channel?.close();
    this.pc?.close();
    for (const track of this.input.stream?.getAudioTracks() ?? []) {
      track.removeEventListener("ended", this.fail);
      track.stop();
    }
    void this.audio?.close();
  };
}

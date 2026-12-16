import { Energy } from "./energy.ts";
export function watch(track: MediaStreamTrack, fail: () => void) {
  track.addEventListener("ended", fail, { once: true });
}
export function monitor(context: AudioContext, frame: (rms: number) => void) {
  const meter = new AudioWorkletNode(context, "voice-meter", { outputChannelCount: [1] });
  meter.port.onmessage = (e) => {
    meter.port.postMessage(null);
    frame(e.data);
  };
  meter.onprocessorerror = () => frame(Number.NaN);
  return meter;
}
interface Fixture {
  context: AudioContext;
  signal: AbortSignal;
  scenario: string;
  fail: () => void;
}
export class LocalPeer {
  private pc = new RTCPeerConnection();
  private tone: GainNode;
  private channel?: RTCDataChannel;
  private timer?: ReturnType<typeof setTimeout>;
  private correction?: ReturnType<typeof setTimeout>;
  private turn = 0;
  private time = 0;
  private options: Fixture;
  constructor(options: Fixture) {
    this.options = options;
    const { context, signal, fail } = options;
    const source = context.createOscillator();
    source.frequency.value = 440;
    this.tone = context.createGain();
    this.tone.gain.value = 0;
    const destination = context.createMediaStreamDestination();
    source.connect(this.tone).connect(destination);
    source.start();
    const track = destination.stream.getAudioTracks()[0];
    this.pc.addTrack(track, destination.stream);
    this.pc.ondatachannel = ({ channel }) => {
      this.channel = channel;
      channel.onopen = () => this.send({ type: "session.started" });
      channel.onerror = fail;
    };
    this.pc.ontrack = (e) => {
      const energy = new Energy((active) => this.speech(active));
      const meter = monitor(context, (rms) => {
        if (!signal.aborted) Number.isFinite(rms) ? energy.frame(rms) : fail();
      });
      const silent = context.createGain();
      silent.gain.value = 0;
      context
        .createMediaStreamSource(new MediaStream([e.track]))
        .connect(meter)
        .connect(silent)
        .connect(context.destination);
    };
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(this.correction);
        clearTimeout(this.timer);
        source.stop();
        track.stop();
        this.pc.close();
      },
      { once: true },
    );
  }
  private send(data: object) {
    if (this.options.signal.aborted) return;
    if (this.channel?.readyState !== "open" || this.channel.bufferedAmount > 16384) {
      this.options.fail();
      return;
    }
    this.channel.send(JSON.stringify({ ...data, event_id: crypto.randomUUID() }));
  }
  private say(delta: string) {
    this.send({
      type: "session.input_transcript.delta",
      start_ms: this.time,
      end_ms: ++this.time,
      delta,
    });
  }
  private speech(active: boolean) {
    if (!this.channel || this.channel.readyState !== "open") return;
    const { scenario } = this.options;
    if (!active) {
      if (scenario === "pause" && this.turn === 1) return;
      this.delegate();
      return;
    }
    this.turn++;
    const lines: Record<string, string> = {
      correction: "I would sort",
      quiet: "Please be quiet for a minute",
      clarify: "Clarify the constraints",
      identifier: "I use seen_ids and O(n log n)",
      edit: "I would sort",
      pause: "I am thinking",
    };
    this.say(
      this.turn === 1
        ? (lines[scenario] ?? "I use a map")
        : scenario === "acknowledge"
          ? " mm-hmm"
          : scenario === "interrupt"
            ? " wait, I changed that to a map"
            : " now I use a map",
    );
    if (scenario === "correction" && this.turn === 1)
      this.correction = setTimeout(() => this.say(" actually I will use a map"), 450);
  }
  delegate() {
    this.send({
      type: "session.delegation.created",
      offset_ms: this.time,
      delegation: { id: crypto.randomUUID(), type: "delegation", target: "client" },
    });
  }
  async answer(offer: string) {
    await this.pc.setRemoteDescription({ type: "offer", sdp: offer });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await gathered(this.pc, this.options.signal);
    return this.pc.localDescription?.sdp;
  }
  play() {
    this.cut();
    this.tone.gain.value = 0.12;
    this.timer = setTimeout(() => this.cut(), 2200);
  }
  cut() {
    clearTimeout(this.timer);
    this.tone.gain.value = 0;
  }
}
export function gathered(pc: RTCPeerConnection, signal: AbortSignal) {
  signal.throwIfAborted();
  if (pc.iceGatheringState === "complete") return;
  return new Promise<void>((resolve, reject) => {
    function done() {
      if (signal.aborted || pc.iceGatheringState === "complete") {
        signal.removeEventListener("abort", done);
        pc.removeEventListener("icegatheringstatechange", done);
        if (signal.aborted) reject(Error("Closed"));
        else resolve();
      }
    }
    pc.addEventListener("icegatheringstatechange", done);
    signal.addEventListener("abort", done);
  });
}

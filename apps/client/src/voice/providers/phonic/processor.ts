// Web Audio renders this graph at 16 kHz, resampling both device boundaries.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

interface Playback {
  pcm: Int16Array;
  answer: boolean;
  generation: number;
}
class Duplex extends AudioWorkletProcessor {
  private frame = new Int16Array(320);
  private at = 0;
  private queued = 0;
  private voice = false;
  private count = 0;
  private queue: Playback[] = [];
  private cursor = 0;
  private sounding = false;
  private muted = false;
  private active = false;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === "start") this.active = true;
      else if (data === "ack") this.queued--;
      else if (data === "clear") {
        this.queue = [];
        this.cursor = 0;
        this.silence();
      } else if (typeof data === "boolean") this.muted = data;
      else if (this.queue.length >= 2) this.port.postMessage("fault");
      else this.queue.push(data);
    };
  }
  private silence() {
    if (this.sounding) this.port.postMessage("silenced");
    this.sounding = false;
  }
  private capture() {
    if (++this.queued > 25) {
      this.active = false;
      this.port.postMessage("fault");
      return;
    }
    let energy = 0;
    for (const value of this.frame) energy += (value / 32768) ** 2;
    const voiced = Math.sqrt(energy / 320) >= 0.015;
    this.count = voiced === this.voice ? 0 : this.count + 1;
    if (this.count === (this.voice ? 10 : 2)) {
      this.count = 0;
      this.voice = voiced;
      this.port.postMessage(voiced ? "speechStart" : "speechEnd");
    }
    this.port.postMessage(this.frame);
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (!this.active) return true;
    const input = inputs[0]?.[0],
      output = outputs[0][0];
    for (let i = 0; i < output.length; i++) {
      this.frame[this.at++] = this.muted
        ? 0
        : Math.round(Math.min(1, Math.max(-1, input?.[i] ?? 0)) * 32767);
      if (this.at === 320) {
        this.at = 0;
        this.capture();
      }
      const head = this.queue[0];
      if (!head) continue;
      const sample = head.pcm[this.cursor++] / 32768;
      output[i] = sample;
      if (!this.sounding && Math.abs(sample) > 0.0005) {
        this.sounding = true;
        this.port.postMessage({ generation: head.generation, answer: head.answer });
      }
      if (this.cursor === head.pcm.length) {
        this.queue.shift();
        this.cursor = 0;
        this.silence();
      }
    }
    return true;
  }
}
registerProcessor("phonic", Duplex);

export {};

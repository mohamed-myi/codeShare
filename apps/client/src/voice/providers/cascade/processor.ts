// The AudioContext resamples both the supplied MediaStream and hardware output.
declare class AudioWorkletProcessor {
  port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
class CascadeProcessor extends AudioWorkletProcessor {
  private ring = new Int16Array(16000 * 8);
  private head = 0;
  private size = 0;
  private output = 0;
  private ended = false;
  private audible = false;
  private frame = new Int16Array(1280);
  private index = 0;
  private credit = 12;
  private running = false;
  private muted = false;
  private voiced = 0;
  private quiet = 0;
  private speaking = false;
  private energy = 0;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      switch (data.kind) {
        case "ready":
          this.running = true;
          break;
        case "mute":
          this.muted = data.muted;
          if (this.muted) this.frame.fill(0);
          break;
        case "ack":
          this.credit++;
          break;
        case "clear":
          this.finish(false);
          break;
        case "begin":
          this.output = data.output;
          break;
        case "done":
          this.ended = true;
          break;
        case "audio": {
          const samples = new Int16Array(data.data);
          if (this.size + samples.length > this.ring.length) {
            this.fault();
            return;
          }
          for (const sample of samples)
            this.ring[(this.head + this.size++) % this.ring.length] = sample;
          break;
        }
      }
    };
    this.port.postMessage({ kind: "initialized" });
  }
  private fault() {
    this.running = false;
    this.size = 0;
    this.port.postMessage({ kind: "fault" });
  }
  private finish(heard: boolean) {
    if (this.audible) this.port.postMessage({ kind: "silenced", output: this.output, heard });
    this.audible = false;
    this.size = 0;
    this.ended = false;
    this.output = 0;
  }
  private detect() {
    if (Math.sqrt(this.energy / 320) >= 0.015) {
      this.quiet = 0;
      if (++this.voiced === 2 && !this.speaking) {
        this.speaking = true;
        this.port.postMessage({ kind: "speechStart" });
      }
    } else {
      this.voiced = 0;
      if (++this.quiet === 10 && this.speaking) {
        this.speaking = false;
        this.port.postMessage({ kind: "speechEnd" });
      }
    }
    this.energy = 0;
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (!this.running) return true;
    const input = inputs[0]?.[0],
      out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      const x = this.muted ? 0 : (input?.[i] ?? 0);
      this.energy += x * x;
      this.frame[this.index++] = Math.max(-32768, Math.min(32767, x * 32768));
      if (this.index % 320 === 0) this.detect();
      if (this.index === 1280) {
        if (--this.credit < 0) {
          this.fault();
          return true;
        }
        this.port.postMessage({ kind: "pcm", data: this.frame.buffer });
        this.index = 0;
      }
      if (this.size) {
        const value = this.ring[this.head] / 32768;
        this.head = (this.head + 1) % this.ring.length;
        this.size--;
        out[i] = value;
        if (!this.audible && Math.abs(value) > 0.001) {
          this.audible = true;
          this.port.postMessage({ kind: "sound", output: this.output });
        }
      }
    }
    if (!this.size && this.ended) this.finish(true);
    return true;
  }
}
registerProcessor("cascade", CascadeProcessor);

export {};

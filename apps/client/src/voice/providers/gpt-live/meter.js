// Keep exact frame boundaries across 128-sample render quanta.
class Meter extends AudioWorkletProcessor {
  pending = 0;
  constructor() {
    super();
    this.port.onmessage = () => {
      this.pending--;
    };
  }
  count = 0;
  sum = 0;
  process(inputs, outputs) {
    const input = inputs[0][0];
    const output = outputs[0][0];
    if (input) output.set(input);
    for (const value of output) {
      this.sum += value * value;
      if (++this.count === Math.round(sampleRate / 50)) {
        if (++this.pending > 50) {
          output.fill(0);
          this.port.postMessage(Number.NaN);
          return false;
        }
        this.port.postMessage(Math.sqrt(this.sum / this.count));
        this.count = 0;
        this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-meter", Meter);

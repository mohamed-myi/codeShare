declare module "@echogarden/espeak-ng-emscripten" {
  interface Synth {
    get_samplerate(): number;
    set_voice(name: string, language: string): number;
    synthesize(text: string, callback: (audio: Int16Array) => void): void;
  }
  export default function init(): Promise<{
    eSpeakNGWorker: new () => Synth;
    destroy: (worker: Synth) => void;
  }>;
}

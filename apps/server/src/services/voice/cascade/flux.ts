import WebSocket from "ws";
import { z } from "zod";
import { readVoiceKey } from "../credentials.js";
import { parseTurn, type Turn } from "./turns.js";

type Path = "listen" | "speak";
export type Dial = (path: Path) => WebSocket;
export async function credential(name: "deepgram" | "openai") {
  return name === "deepgram"
    ? readVoiceKey({ provider: "deepgram", file: "cascade-deepgram" })
    : readVoiceKey({ provider: "openai", file: "cascade-openai" });
}
export function liveDial(key: string): Dial {
  return (path) => {
    const query =
      path === "listen"
        ? "model=flux-general-en&eager_eot_threshold=0.5&eot_threshold=0.85&eot_timeout_ms=4000"
        : "model=flux-sienna-en";
    return new WebSocket(
      `wss://api.deepgram.com/v2/${path}?${query}&encoding=linear16&sample_rate=16000`,
      {
        headers: { Authorization: `Token ${key}` },
        handshakeTimeout: 8000,
        maxPayload: 262144,
        perMessageDeflate: false,
      },
    );
  };
}
interface Wire {
  dial: Dial;
  signal: AbortSignal;
  timeout?: number;
  fail: () => void;
  receive: (info: Turn) => void;
  audio: (chunk: Buffer) => void;
  done: () => void;
}
export interface Pair {
  input: (pcm: Buffer) => void;
  speak: (text: string) => void;
  cancel: () => void;
  close: () => void;
}
const lifecycle = z.object({
  type: z.enum(["SpeechStarted", "Flushed", "SpeechMetadata"]),
  speech_id: z.string().min(1).max(128),
});
export function connect(wire: Wire): Promise<Pair> {
  return new Promise((resolve, reject) => {
    let closed = false,
      ready = false,
      listening = false,
      writable = false;
    let stt: WebSocket | undefined, tts: WebSocket | undefined;
    let pending = "",
      speech = "",
      bytes = 0;
    let deadline: ReturnType<typeof setTimeout>;
    // Binary PCM has no generation tag. Never reuse an interrupted transport.
    const retiring = new Set<WebSocket>();
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      wire.signal.removeEventListener("abort", close);
      for (const socket of retiring) socket.terminate();
      stt?.terminate();
      tts?.terminate();
      reject(Error("Cascade unavailable"));
    }
    function fail() {
      if (closed) return;
      close();
      if (ready) wire.fail();
    }
    function arm() {
      clearTimeout(deadline);
      deadline = setTimeout(fail, wire.timeout ?? 10000);
    }
    function flush() {
      if (!pending || !writable || !tts) return;
      tts.send(JSON.stringify({ type: "Speak", text: pending }));
      tts.send('{"type":"Flush"}');
      arm();
    }
    function onConnected(path: Path) {
      if (path === "listen") listening = true;
      else writable = true;
      if (!listening || !writable) return;
      clearTimeout(deadline);
      if (ready) {
        flush();
        return;
      }
      ready = true;
      resolve({ close, input, speak, cancel });
    }
    function input(pcm: Buffer) {
      if (closed || !stt || pcm.length !== 2560 || stt.bufferedAmount > 32000) throw Error();
      stt.send(pcm);
    }
    function speak(text: string) {
      if (closed || pending) throw Error();
      pending = text;
      bytes = 0;
      flush();
    }
    function cancel() {
      if (closed) return;
      const old = tts;
      writable = false;
      pending = "";
      speech = "";
      tts = undefined;
      if (old?.readyState === WebSocket.OPEN) {
        old.send('{"type":"Interrupt"}');
        retiring.add(old);
        old.once("close", () => retiring.delete(old));
        old.close();
        if (retiring.size > 2) {
          fail();
          return;
        }
      } else old?.terminate();
      try {
        arm();
        tts = open("speak");
      } catch {
        fail();
      }
    }
    function output(data: Buffer, binary: boolean) {
      if (!pending) throw Error();
      if (binary) {
        bytes += data.length;
        if (!speech || !data.length || data.length % 2 || bytes > 640000) throw Error();
        for (let i = 0; i < data.length; i += 8192) wire.audio(data.subarray(i, i + 8192));
        return;
      }
      const message = lifecycle.parse(JSON.parse(data.toString()));
      if (message.type === "SpeechStarted") {
        if (speech) throw Error();
        speech = message.speech_id;
      } else if (message.speech_id !== speech) throw Error();
      else if (message.type === "SpeechMetadata") {
        if (!bytes) throw Error();
        clearTimeout(deadline);
        speech = "";
        pending = "";
        wire.done();
      }
    }
    function open(path: Path) {
      const socket = wire.dial(path);
      const current = () => !closed && socket === (path === "listen" ? stt : tts);
      const lost = () => {
        if (current()) fail();
      };
      socket.on("error", lost).on("close", lost);
      let connected = false;
      socket.on("message", (data, binary) => {
        if (!current()) return;
        try {
          if (!Buffer.isBuffer(data)) throw Error();
          if (!connected) {
            if (binary || JSON.parse(data.toString()).type !== "Connected") throw Error();
            connected = true;
            onConnected(path);
          } else if (path === "listen") {
            if (binary || !ready) throw Error();
            wire.receive(parseTurn(data.toString()));
          } else output(data, binary);
        } catch {
          fail();
        }
      });
      return socket;
    }
    if (wire.signal.aborted) {
      close();
      return;
    }
    wire.signal.addEventListener("abort", close, { once: true });
    try {
      arm();
      stt = open("listen");
      tts = open("speak");
    } catch {
      fail();
    }
  });
}

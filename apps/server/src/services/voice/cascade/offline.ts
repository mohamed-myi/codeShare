import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import type { Dial } from "./flux.js";

export const scenario = z.enum([
  "correction",
  "pause",
  "quiet",
  "acknowledge",
  "interrupt",
  "edit",
  "identifier",
  "clarify",
]);
type Scenario = z.infer<typeof scenario>;
const scripts: Record<Scenario, string> = {
  correction: "Actually I will use a map",
  pause: "I would start by sorting",
  quiet: "Please be quiet for a minute",
  acknowledge: "Use a map",
  interrupt: "I will use sorting",
  edit: "I will use sorting",
  identifier: "seen_ids costs O(n log n)",
  clarify: "Can you clarify the constraints?",
};
async function engine() {
  const { default: init } = await import("@echogarden/espeak-ng-emscripten");
  return init();
}
let moduleReady: ReturnType<typeof engine> | undefined;
function recognition(socket: WebSocket, id: Scenario) {
  let silentFrames = 0;
  let requestedAt = Infinity;
  let frames = 0,
    started = false,
    overlap = false;
  function turn(event: string, transcript: string, index = 0) {
    socket.send(
      JSON.stringify({
        type: "TurnInfo",
        turn_index: index,
        event,
        transcript,
        audio_window_end: frames * 0.08,
        end_of_turn_confidence: event === "EndOfTurn" ? 0.99 : 0.6,
      }),
    );
  }
  socket.on("message", (data, binary) => {
    if (!binary || !Buffer.isBuffer(data) || data.length !== 2560) {
      socket.terminate();
      return;
    }
    if (!started && !data.some((x) => x !== 0)) return;
    started = true;
    frames++;
    const text = scripts[id];
    if (id === "correction") {
      if (frames === 2) turn("Update", "I will try sorting");
      if (frames === 7) turn("EagerEndOfTurn", "I will try sorting");
      if (frames === 10) turn("TurnResumed", "I will try sorting");
      if (frames === 12) turn("Update", text);
      if (frames === 23) turn("EndOfTurn", text);
    } else if (id === "pause") {
      if (frames === 3) turn("EagerEndOfTurn", "I would start by");
      if (frames === 41) turn("TurnResumed", "I would start by");
      if (frames === 50) turn("EndOfTurn", text);
    } else {
      if (frames === 3) turn("Update", text);
      if (frames === 23) turn("EndOfTurn", text);
      if (id !== "quiet") return;
      if (frames === 23) requestedAt = Date.now();
      // A replay and its receiving context can drift. Find the next voiced
      // packet and endpoint on trailing silence, without a fixed final index.
      if (frames < 774 && Date.now() - requestedAt < 60000) return;
      let voiced = false;
      for (let i = 0; i < data.length; i += 2) {
        if (Math.abs(data.readInt16LE(i)) > 490) {
          voiced = true;
          break;
        }
      }
      if (voiced) {
        if (!overlap) turn("Update", "Use a map", 1);
        overlap = true;
        silentFrames = 0;
      } else if (overlap && ++silentFrames === 4) turn("EndOfTurn", "Use a map", 1);
    }
  });
  return () => {
    if (overlap) return;
    overlap = true;
    if (id === "acknowledge") turn("EndOfTurn", "mm-hmm", 1);
    if (id === "interrupt") {
      turn("Update", "wait", 1);
      turn("EndOfTurn", "wait I changed to a map", 1);
    }
  };
}
export async function localPeers(id: Scenario) {
  moduleReady ??= engine();
  const module = await moduleReady;
  const token = randomUUID();
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    maxPayload: 8192,
    verifyClient: ({ req }: { req: IncomingMessage }) => req.headers.authorization === token,
  });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const sockets = new Map<string, WebSocket>();
  let overlap: () => void = () => {};
  server.on("connection", (socket, request) => {
    socket.on("error", () => socket.terminate());
    const path = request.url?.slice(1) ?? "";
    sockets.set(path, socket);
    socket.send('{"type":"Connected"}');
    if (path === "listen") {
      overlap = recognition(socket, id);
      return;
    }
    let text = "",
      serial = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    socket.on("close", () => clearInterval(timer));
    socket.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "Speak") {
          text = z.string().max(4096).parse(msg.text);
          return;
        }
        if (msg.type === "Interrupt") {
          clearInterval(timer);
          socket.send(Buffer.alloc(640, 90));
          return;
        }
        if (msg.type !== "Flush" || !text) throw Error();
        const speech_id = String(++serial);
        const synth = new module.eSpeakNGWorker();
        const chunks: Buffer[] = [];
        const rate = synth.get_samplerate();
        try {
          synth.set_voice("en-us", "en");
          synth.synthesize(text, (a) => {
            chunks.push(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
          });
        } finally {
          module.destroy(synth);
        }
        text = "";
        const raw = Buffer.concat(chunks);
        const pcm = Buffer.alloc(Math.floor(((raw.length / 2) * 16000) / rate) * 2);
        for (let i = 0; i < pcm.length / 2; i++)
          pcm.writeInt16LE(raw.readInt16LE(Math.floor((i * rate) / 16000) * 2), i * 2);
        socket.send(JSON.stringify({ type: "SpeechStarted", speech_id }));
        socket.send(JSON.stringify({ type: "Flushed", speech_id }));
        let offset = 0;
        timer = setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) {
            clearInterval(timer);
            return;
          }
          socket.send(pcm.subarray(offset, offset + 2560));
          offset += 2560;
          if (offset === 2560 * 7) overlap();
          if (offset >= pcm.length) {
            clearInterval(timer);
            socket.send(JSON.stringify({ type: "SpeechMetadata", speech_id }));
          }
        }, 65);
      } catch {
        socket.terminate();
      }
    });
  });
  const dial: Dial = (path) =>
    new WebSocket("ws://127.0.0.1:" + address.port + "/" + path, {
      headers: { Authorization: token },
      maxPayload: 262144,
    });
  return {
    dial,
    drop: (path: string) => sockets.get(path)?.terminate(),
    close() {
      for (const socket of server.clients) socket.terminate();
      server.close();
    },
  };
}

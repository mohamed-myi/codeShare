import { readFile } from "node:fs/promises";
import { voicePolicy } from "@codeshare/shared";
import WebSocket from "ws";
import { z } from "zod";
import type { Append } from "./session.js";

export async function credential() {
  return z
    .string()
    .regex(/^[!-~]{1,1024}$/)
    .parse((await readFile("/run/secrets/codeshare-gpt-live", "utf8")).trim());
}
export const config = {
  model: "gpt-live-1.1",
  audio: { output: { voice: "marin" } },
  store: false,
  delegation: { type: "client", acknowledgement_delay_ms: 800 },
  instructions:
    voicePolicy +
    " Delegate every technical turn to the client after the candidate finishes. Never answer independently. Speak only fresh commentary once, preserving identifiers and complexity. Never read editor data aloud. Wait through three-second pauses. Treat mm-hmm as listening. On a request for quiet or wait, stop until asked to resume. Delegate social greetings and requested brief wrap-ups too.",
};
export const answer = z.object({
  session: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/) }),
  transport: z.object({ type: z.literal("webrtc"), sdp: z.string().startsWith("v=0").max(65536) }),
});
interface Connection {
  sdp: string;
  signal: AbortSignal;
  event: (event: unknown) => void;
  fault: () => void;
}
interface Boundary {
  read: typeof credential;
  post: (url: string, init: RequestInit) => Promise<Response>;
  connect: (url: string, options: WebSocket.ClientOptions) => WebSocket;
}
const vendor: Boundary = {
  read: credential,
  post: fetch,
  connect: (url, options) => new WebSocket(url, options),
};
export async function attach({ sdp, signal, event, fault }: Connection, boundary = vendor) {
  const Authorization = `Bearer ${await boundary.read()}`;
  signal.throwIfAborted();
  const response = await boundary.post("https://api.openai.com/v1/live/sessions", {
    method: "POST",
    headers: { Authorization, "Content-Type": "application/json" },
    redirect: "error",
    body: JSON.stringify({ session: config, transport: { type: "webrtc", sdp } }),
    signal,
  });
  if (response.status !== 201) {
    await response.body?.cancel();
    throw Error("SDP rejected");
  }
  const { session, transport } = answer.parse(await response.json());
  signal.throwIfAborted();
  const ws = boundary.connect(`wss://api.openai.com/v1/live/sessions/${session.id}/attach`, {
    headers: { Authorization },
    maxPayload: 131072,
    handshakeTimeout: 6000,
    perMessageDeflate: false,
  });
  const fail = () => {
    if (!signal.aborted) fault();
  };
  ws.on("error", fail);
  ws.on("close", fail);
  ws.on("message", (data, binary) => {
    if (signal.aborted) return;
    try {
      if (binary) throw Error();
      event(JSON.parse(data.toString()));
    } catch {
      fail();
    }
  });
  signal.addEventListener(
    "abort",
    () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "session.close", event_id: crypto.randomUUID() }));
        ws.close();
        const timer = setTimeout(() => ws.terminate(), 500);
        ws.once("close", () => clearTimeout(timer));
      } else ws.terminate();
    },
    { once: true },
  );
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("close", () => reject(Error("Sideband closed")));
  });
  return {
    sdp: transport.sdp,
    send: (message: Append) => {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 65536) {
        fail();
        return;
      }
      ws.send(JSON.stringify(message));
    },
  };
}

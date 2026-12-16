import { readFile } from "node:fs/promises";
import WebSocket from "ws";
import { z } from "zod";
import type { Peer } from "./protocol.js";

export async function credential(name: "phonic" | "openai") {
  const value = await readFile(`/run/secrets/codeshare-${name}`, "utf8");
  return z
    .string()
    .trim()
    .regex(/^[!-~]{1,1024}$/)
    .parse(value);
}

interface Options {
  signal: AbortSignal;
  deliver: (data: unknown) => void;
  fail: () => void;
}
export async function live({ signal, deliver, fail }: Options): Promise<Peer> {
  const key = await credential("phonic");
  signal.throwIfAborted();
  const socket = new WebSocket("wss://api.phonic.ai/v1/sts/ws", {
    headers: { Authorization: `Bearer ${key}` },
    maxPayload: 96000,
    handshakeTimeout: 6000,
    perMessageDeflate: false,
  });
  const close = () => socket.terminate();
  signal.addEventListener("abort", close, { once: true });
  socket.on("error", fail).on("close", fail);
  socket.on("message", (data, binary) => {
    if (signal.aborted) return;
    try {
      if (binary) return fail();
      deliver(JSON.parse(data.toString()));
    } catch {
      fail();
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("close", () => reject(new Error("Unavailable")));
  });
  return {
    close,
    send(message) {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 64000) return fail();
      socket.send(JSON.stringify(message));
    },
  };
}

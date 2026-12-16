import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io } from "socket.io-client";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRoomStore } from "../../../models/MemoryRoomStore.js";
import { registerLive } from "./route.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const release of cleanup.splice(0)) release();
});
const open = {
  kind: "open",
  live: false,
  sdp: "v=0",
  initial: { title: "Two Sum", code: "", revision: 0, explanation: 0, description: "", run: null },
};
async function fixture() {
  const store = new MemoryRoomStore();
  const { roomCode } = await store.create("collaboration");
  const http = createServer();
  const server = new Server(http);
  const origin = "http://localhost:5173";
  server.on("connection", (socket) => {
    socket.data.roomCode = roomCode;
    void socket.join(roomCode);
  });
  registerLive({ io: server, store, allowed: [origin] });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw Error();
  const client = io(`http://127.0.0.1:${address.port}`, {
    transports: ["websocket"],
    extraHeaders: { origin },
    reconnection: false,
  });
  cleanup.push(() => {
    client.close();
    void server.close();
  });
  await new Promise<void>((resolve) => client.once("connect", resolve));
  const socketId = client.id ?? "";
  await store.update(roomCode, (room) => {
    room.addUser("Alice", "peer", socketId);
    room.problemId = "two-sum";
  });
  const id = crypto.randomUUID();
  function send(data: unknown, session: string = id) {
    client.emit("gpt-live", { id: session, index: 0, last: true, part: JSON.stringify(data) });
  }
  function reply() {
    return new Promise<string>((resolve) =>
      client.once("gpt-live:reply", (m) => resolve(m.data.kind)),
    );
  }
  return { send, reply, client, server, roomCode, store, socketId };
}
it("scopes control to a trial and revokes on join", async () => {
  const { send, reply, server, roomCode } = await fixture();
  send(open);
  expect(await reply()).toBe("answerSdp");
  send({ kind: "stop" }, crypto.randomUUID());
  send({ kind: "ready" });
  expect(await reply()).toBe("ready");
  const outcome = reply();
  server.of("/").adapter.addAll("second", new Set([roomCode]));
  expect(await outcome).toBe("fault");
});
it("rejects malformed events, allows retry and revokes on room change", async () => {
  const { send, reply, server, socketId } = await fixture();
  send(open);
  expect(await reply()).toBe("answerSdp");
  send({ kind: "speech", active: 23 });
  expect(await reply()).toBe("fault");
  send(open, crypto.randomUUID());
  expect(await reply()).toBe("answerSdp");
  const socket = server.of("/").sockets.get(socketId);
  if (!socket) throw Error();
  socket.data.roomCode = "elsewhere";
  expect(await reply()).toBe("fault");
});
it.each([false, true])("times out setup or expires a ready session (%s)", async (ready) => {
  const { send, reply } = await fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  send(open);
  expect(await reply()).toBe("answerSdp");
  if (ready) {
    send({ kind: "ready" });
    expect(await reply()).toBe("ready");
  }
  const outcome = reply();
  await vi.advanceTimersByTimeAsync(ready ? 900000 : 16000);
  expect(await outcome).toBe("fault");
});
it("disconnect removes the room lease and timers", async () => {
  const { send, reply, client, server } = await fixture();
  send(open);
  expect(await reply()).toBe("answerSdp");
  client.disconnect();
  await vi.waitFor(() => expect(server.of("/").sockets.size).toBe(0));
});
it("does not accept a previously stopped session identifier", async () => {
  const { send, reply } = await fixture();
  send(open);
  expect(await reply()).toBe("answerSdp");
  send({ kind: "stop" });
  send(open);
  expect(await reply()).toBe("fault");
});

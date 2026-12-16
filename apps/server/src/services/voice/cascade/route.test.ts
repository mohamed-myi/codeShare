import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io } from "socket.io-client";
import { expect, test } from "vitest";
import { MemoryRoomStore } from "../../../models/MemoryRoomStore.js";
import { registerCascade } from "./route.js";

test("socket scope rejects origin, invalid packets, wrong seat and problem, revokes on join and allows fresh retry", async () => {
  const roomStore = new MemoryRoomStore();
  const { roomCode } = await roomStore.create("collaboration");
  const http = createServer();
  const server = new Server(http, { transports: ["websocket"] });
  const origin = "http://localhost:5173";
  server.on("connection", (socket) => {
    socket.data.roomCode = roomCode;
    socket.join(roomCode);
    registerCascade(socket, { allowed: [origin], roomStore });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw Error();
  const client = (source: string) =>
    io("http://127.0.0.1:" + address.port, {
      forceNew: true,
      transports: ["websocket"],
      extraHeaders: { Origin: source },
    });
  const bad = client("https://other.invalid");
  const good = client(origin);
  const problemId = crypto.randomUUID();
  const start = { kind: "start", seq: 0, scenario: "edit", problemId, live: false };
  const data = Buffer.from(
    JSON.stringify({
      title: "Two Sum",
      description: "",
      code: "",
      run: null,
      revision: 0,
      explanation: 0,
    }),
  );
  const snapshot = { kind: "snapshot", seq: 1, epoch: 0, last: true, data };
  const reply = (socket: typeof good) =>
    new Promise<unknown>((resolve) => socket.once("cascade:reply", resolve));
  try {
    await Promise.all([
      new Promise((resolve) => good.once("connect", () => resolve(true))),
      new Promise((resolve) => bad.once("connect", () => resolve(true))),
    ]);
    for (const socket of [bad, good]) {
      const id = crypto.randomUUID();
      await roomStore.update(roomCode, (room) => {
        room.problemId = problemId;
        room.users = [];
        room.addUser("Alice", "peer", bad.id ?? "");
      });
      const denied = reply(socket);
      socket.emit("cascade", { ...start, id });
      expect(await denied).toEqual({ id, kind: "fault" });
    }
    await roomStore.update(roomCode, (room) => {
      room.users[0].socketId = good.id ?? null;
    });
    const wrong = reply(good);
    good.emit("cascade", { ...start, id: crypto.randomUUID(), problemId: "another" });
    expect(await wrong).toMatchObject({ kind: "fault" });
    for (const reason of ["invalid", "join", "stop"]) {
      const id = crypto.randomUUID();
      const ready = reply(good);
      good.emit("cascade", { ...start, id });
      good.emit("cascade", { ...snapshot, id });
      expect(await ready).toEqual({ id, kind: "ready" });
      if (reason === "stop") {
        good.emit("cascade", { kind: "stop", id, seq: 2 });
        break;
      }
      const revoked = reply(good);
      if (reason === "invalid")
        good.emit("cascade", { kind: "pcm", id, seq: 2, data: Buffer.alloc(1) });
      else {
        const other = client(origin);
        try {
          expect(await revoked).toEqual({ id, kind: "fault" });
        } finally {
          other.disconnect();
        }
      }
      expect(await revoked).toEqual({ id, kind: "fault" });
    }
  } finally {
    bad.disconnect();
    good.disconnect();
    await server.close();
  }
}, 12000);

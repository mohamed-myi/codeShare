import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io as connect } from "socket.io-client";
import { expect, it } from "vitest";
import WebSocket from "ws";
import { Room } from "../../../../models/Room.js";
import { phonicRoute } from "../route.js";

it("binds single-use voice access to the originating socket and revokes it on a join or disconnect", async () => {
  const origin = "http://localhost:5173";
  const server = createServer();
  const io = new Server(server, { transports: ["websocket"] });
  const room = new Room("abc", "collaboration");
  room.problemId = "two-sum";
  io.on("connection", (socket) => {
    socket.data.roomCode = room.roomCode;
    socket.join(room.roomCode);
    room.addUser("Alice", "peer", socket.id);
  });
  const upgrade = phonicRoute({ io, origins: [origin], store: { get: async () => room } });
  server.on("upgrade", (req, socket, head) => {
    if (req.url === "/ws/phonic") upgrade({ req, socket, head });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const host = `127.0.0.1:${address.port}`;
  const client = connect(`http://${host}`, {
    transports: ["websocket"],
    extraHeaders: { Origin: origin },
  });
  const sockets: WebSocket[] = [];
  async function open(ticket: unknown) {
    const ws = new WebSocket(`ws://${host}/ws/phonic`, { origin });
    sockets.push(ws);
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        ticket,
        initial: {
          title: "Two Sum",
          description: "",
          code: "",
          run: null,
          revision: 0,
          explanation: 0,
        },
        live: false,
      }),
    );
    return ws;
  }
  try {
    await new Promise<void>((resolve) => client.once("connect", resolve));
    const ticket = () => client.timeout(1000).emitWithAck("phonic:ticket");
    const token = await ticket();
    const first = await open(token);
    expect((await once(first, "message"))[0].toString()).toContain("ready");
    const repeated = await open(token);
    await once(repeated, "close");
    const closed = once(first, "close");
    io.of("/").adapter.emit("join-room", room.roomCode, "second");
    await closed;
    const retry = await open(await ticket());
    await once(retry, "message");
    const lost = once(retry, "close");
    client.disconnect();
    await lost;
  } finally {
    client.disconnect();
    for (const ws of sockets) ws.terminate();
    await io.close();
  }
});

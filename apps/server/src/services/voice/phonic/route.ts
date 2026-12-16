import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { voiceContext } from "@codeshare/shared";
import type { Server, Socket } from "socket.io";
import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Room } from "../../../models/Room.js";
import type { RoomStore } from "../../../models/RoomStore.js";
import { coachTransport } from "../transport.js";
import { Bridge } from "./bridge.js";
import { credential, live } from "./live.js";
import { fakeCoach, offline } from "./offline.js";
import type { Peer } from "./protocol.js";

interface Seat {
  socketId: string;
  roomCode: string;
  problemId: string;
}
export function eligible(room: Room | undefined, seat: Seat) {
  return (
    room?.roomCode === seat.roomCode &&
    room.mode === "collaboration" &&
    room.problemId === seat.problemId &&
    !room.interviewerEnabled &&
    room.users.length === 1 &&
    !!room.findBySocketId(seat.socketId)
  );
}
interface Lease extends Seat {
  socket: Socket;
  revoke: () => void;
}
interface Options {
  io: Server;
  store: Pick<RoomStore, "get">;
  origins: readonly string[];
}
const hello = z.strictObject({ ticket: z.uuid(), live: z.boolean(), initial: voiceContext });
const control = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("running"), active: z.boolean() }),
  z.strictObject({ kind: z.literal("interrupt") }),
  z.strictObject({ kind: z.literal("update"), context: voiceContext }),
]);
export function phonicRoute({ io, store, origins }: Options) {
  const tickets = new Map<string, Lease>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  io.on("connection", (socket) => {
    let lease: Lease | undefined;
    let last = 0,
      requests = 0;
    socket.on("phonic:ticket", async (ack: unknown) => {
      if (typeof ack !== "function") return;
      if (Date.now() - last > 10000) {
        last = Date.now();
        requests = 0;
      }
      if (++requests > 6) return ack(null);
      const roomCode = socket.data.roomCode;
      const room = await store.get(roomCode).catch(() => undefined);
      const seat = { roomCode, socketId: socket.id, problemId: room?.problemId ?? "" };
      if (
        !socket.connected ||
        !seat.problemId ||
        !eligible(room, seat) ||
        !origins.includes(socket.handshake.headers.origin ?? "")
      )
        return ack(null);
      lease?.revoke();
      const token = randomUUID();
      const timer = setTimeout(() => tickets.delete(token), 10000);
      lease = {
        ...seat,
        socket,
        revoke() {
          clearTimeout(timer);
          tickets.delete(token);
        },
      };
      tickets.set(token, lease);
      ack(token);
    });
    socket.on("disconnect", () => lease?.revoke());
  });
  return ({ req, socket, head }: { req: IncomingMessage; socket: Duplex; head: Buffer }) => {
    const origin = req.headers.origin;
    if (!origin || !origins.includes(origin) || wss.clients.size >= 16) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      serve({
        ws,
        io,
        store,
        take: (ticket) => {
          const lease = tickets.get(ticket);
          tickets.delete(ticket);
          return lease?.socket.handshake.headers.origin === origin ? lease : undefined;
        },
      });
    });
  };
}

interface Session extends Pick<Options, "io" | "store"> {
  ws: WebSocket;
  take: (ticket: string) => Lease | undefined;
}
function serve({ ws, io, store, take }: Session) {
  const abort = new AbortController();
  let lease: Lease | undefined, bridge: Bridge | undefined, peer: Peer | undefined;
  let ready = false,
    seq = 0,
    checking = false;
  const adapter = io.of("/").adapter;
  const joined = (room: string) => {
    if (room === lease?.roomCode) stop();
  };
  const departed = (room: string, id: string) => {
    if (room === lease?.roomCode && id === lease?.socketId) stop();
  };
  const timeout = setTimeout(stop, 15000);
  const expiry = setTimeout(stop, 900000);
  const watch = setInterval(() => {
    if (!lease || checking) return;
    checking = true;
    void valid()
      .then((ok) => {
        checking = false;
        if (!ok) stop();
      })
      .catch(stop);
  }, 100);
  function stop() {
    if (abort.signal.aborted) return;
    if (lease) lease.revoke = () => {};
    abort.abort();
    clearTimeout(timeout);
    clearTimeout(expiry);
    clearInterval(watch);
    adapter.off("join-room", joined);
    adapter.off("leave-room", departed);
    bridge?.close();
    peer?.close();
    ws.terminate();
  }
  async function valid() {
    const seat = lease;
    return (
      seat?.socket.connected &&
      seat.socket.rooms.has(seat.roomCode) &&
      seat.socket.data.roomCode === seat.roomCode &&
      eligible(await store.get(seat.roomCode), seat) &&
      !abort.signal.aborted
    );
  }
  async function open(data: string) {
    const { ticket, initial, live: useLive } = hello.parse(JSON.parse(data));
    lease = take(ticket);
    if (!lease) return stop();
    lease.revoke();
    lease.revoke = stop;
    adapter.on("join-room", joined);
    adapter.on("leave-room", departed);
    if (!(await valid())) return stop();
    const deliver = (value: unknown) => bridge?.provider(value);
    peer = useLive ? await live({ deliver, signal: abort.signal, fail: stop }) : offline(deliver);
    if (!(await valid())) return stop();
    bridge = new Bridge({
      initial,
      coach: useLive ? coachTransport({ credential: () => credential("openai") }) : fakeCoach,
      send: (m) => peer?.send(m),
      fault: stop,
      emit: (event) => {
        if (abort.signal.aborted || ws.bufferedAmount > 512000) return stop();
        if (event.kind === "ready") {
          clearTimeout(timeout);
          ready = true;
        }
        // A synthetic tone proves playout, but cannot measure meaningful speech.
        const payload = !useLive && event.kind === "audio" ? { ...event, answer: false } : event;
        ws.send(JSON.stringify({ seq, event: payload }));
      },
    });
    bridge.start();
  }
  let start = Date.now(),
    count = 0,
    bytes = 0,
    pending = 0;
  ws.on("close", stop).on("error", stop);
  ws.on("message", (raw, binary) => {
    if (abort.signal.aborted) return;
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.toString());
    if (Date.now() - start >= 1000) {
      start = Date.now();
      count = 0;
      bytes = 0;
    }
    bytes += data.length;
    if (++count > 120 || bytes > 4000000 || pending >= 25) return stop();
    if (!lease) {
      if (binary) return stop();
      void open(data.toString()).catch(stop);
      return;
    }
    if (!ready || !bridge) return stop();
    pending++;
    void valid()
      .then((ok) => {
        pending--;
        if (!ok || !bridge) return stop();
        if (binary) return bridge.input(data);
        const message = control.parse(JSON.parse(data.toString()));
        seq++;
        if (message.kind === "interrupt") bridge.interrupt();
        else if (message.kind === "running") bridge.running(message.active);
        else bridge.update(message.context);
      })
      .catch(stop);
  });
}

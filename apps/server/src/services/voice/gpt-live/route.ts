import { voiceContext } from "@codeshare/shared";
import type { Server, Socket } from "socket.io";
import { z } from "zod";
import type { Room } from "../../../models/Room.js";
import type { RoomStore } from "../../../models/RoomStore.js";
import { coachTransport } from "../transport.js";
import { attach, credential } from "./live.js";
import { offlineCoach, Session } from "./session.js";

interface Scope {
  room?: Room;
  code: string;
  socketId: string;
  origin?: string;
  allowed: string[];
}
export function authorized({ room, code, socketId, origin, allowed }: Scope) {
  return !!(
    origin &&
    allowed.includes(origin) &&
    room?.roomCode === code &&
    room.mode === "collaboration" &&
    room.problemId &&
    !room.interviewerEnabled &&
    room.users.length === 1 &&
    room.users[0].connected &&
    room.users[0].socketId === socketId
  );
}
const packet = z.strictObject({
  id: z.uuid(),
  part: z.string().min(1).max(2000),
  index: z.number().int().min(0).max(640),
  last: z.boolean(),
});
const open = z.strictObject({
  kind: z.literal("open"),
  live: z.boolean(),
  initial: voiceContext,
  sdp: z.string().startsWith("v=0").max(65536),
});
const command = z.discriminatedUnion("kind", [
  open,
  z.strictObject({ kind: z.literal("update"), context: voiceContext }),
  z.strictObject({ kind: z.literal("speech"), active: z.boolean() }),
  z.strictObject({ kind: z.literal("fixture"), event: z.unknown() }),
  z.strictObject({ kind: z.enum(["stop", "interrupt", "ready"]) }),
]);
interface Settings {
  io: Server;
  store: RoomStore;
  allowed: string[];
}
interface Trial {
  id: string;
  code: string;
  problem: string;
  abort: AbortController;
  session?: Session;
  live: boolean;
  ready: boolean;
  epoch: number;
}
export function registerLive(settings: Settings) {
  const active = new Map<string, () => void>();
  settings.io.of("/").adapter.on("join-room", (room) => active.get(room)?.());
  settings.io.of("/").adapter.on("leave-room", (room) => active.get(room)?.());
  settings.io.on("connection", (socket) => bind(socket, { ...settings, active }));
}
function bind(
  socket: Socket,
  { active, allowed, store }: Settings & { active: Map<string, () => void> },
) {
  let current: Trial | undefined;
  const used = new Set<string>();
  const opening = new Set<string>();
  let parts: string[] = [];
  let assembling = "";
  let windowStart = Date.now(),
    frames = 0,
    starts = 0;
  let backlog = 0,
    queue = Promise.resolve();
  function output(id: string, data: unknown) {
    if (socket.connected) socket.emit("gpt-live:reply", { id, data });
  }
  function stop(trial: Trial, fault = false) {
    if (current !== trial) return;
    current = undefined;
    ready = undefined;
    parts = [];
    active.delete(trial.code);
    trial.abort.abort();
    trial.session?.close();
    if (fault) output(trial.id, { kind: "fault" });
  }
  async function check(code: string) {
    const room = await store.get(code);
    if (
      !socket.connected ||
      socket.data.leaveState ||
      socket.data.roomCode !== code ||
      !socket.rooms.has(code) ||
      !authorized({
        room,
        code,
        socketId: socket.id,
        origin: socket.handshake.headers.origin,
        allowed,
      })
    )
      throw Error("Denied");
    return room?.problemId;
  }
  async function start(id: string, msg: z.infer<typeof open>) {
    const code = z.string().min(1).parse(socket.data.roomCode);
    if (used.has(id) || used.size >= 128) throw Error("Expired trial");
    used.add(id);
    opening.add(id);
    const problem = await check(code).catch(() => undefined);
    if (!opening.delete(id)) return;
    if (!problem || current || active.has(code) || active.size >= 8 || ++starts > 6)
      throw Error("Busy");
    const trial: Trial = {
      id,
      code,
      problem,
      abort: new AbortController(),
      live: msg.live,
      ready: false,
      epoch: 0,
    };
    current = trial;
    const fault = () => stop(trial, true);
    active.set(code, fault);
    const signal = trial.abort.signal;
    const expiry = setTimeout(fault, 900000);
    const setup = setTimeout(fault, 16000);
    const poll = setInterval(
      () =>
        void check(code)
          .then((p) => {
            if (p !== problem) fault();
          })
          .catch(fault),
      500,
    );
    signal.addEventListener(
      "abort",
      () => {
        clearInterval(poll);
        clearTimeout(expiry);
        clearTimeout(setup);
      },
      { once: true },
    );
    const early: unknown[] = [];
    const peer = msg.live
      ? await attach({
          sdp: msg.sdp,
          signal,
          fault,
          event: (event) => {
            const { type } = z.object({ type: z.string() }).parse(event);
            if (type === "error" || type === "session.closed") {
              fault();
              return;
            }
            if (
              ![
                "session.input_transcript.delta",
                "session.output_transcript.delta",
                "session.delegation.created",
              ].includes(type)
            )
              return;
            if (trial.ready) trial.session?.event(event);
            else if (early.length < 32) early.push(event);
            else fault();
          },
        })
      : undefined;
    if (signal.aborted) return;
    output(id, { kind: "answerSdp", sdp: peer?.sdp ?? null });
    return () => {
      clearTimeout(setup);
      trial.session = new Session({
        initial: msg.initial,
        transport: msg.live ? coachTransport({ credential }) : offlineCoach,
        send: (m) => {
          if (peer) peer.send(m);
        },
        emit: (data) => {
          if (!signal.aborted)
            output(id, data.kind === "permit" ? { ...data, epoch: trial.epoch } : data);
        },
        fault,
      });
      for (const event of early) trial.session?.event(event);
      early.length = 0;
    };
  }
  let ready: (() => void) | undefined;
  async function handle(id: string, msg: z.infer<typeof command>) {
    if (msg.kind === "open") {
      ready = await start(id, msg);
      return;
    }
    const trial = current;
    if (!trial || trial.id !== id) return;
    if (msg.kind === "stop") {
      stop(trial);
      return;
    }
    if ((await check(trial.code)) !== trial.problem) throw Error();
    if (current !== trial) return;
    if (msg.kind === "ready" && !trial.ready) {
      trial.ready = true;
      output(id, { kind: "ready" });
      ready?.();
      ready = undefined;
      return;
    }
    const session = trial.session;
    if (!trial.ready || !session) throw Error();
    switch (msg.kind) {
      case "interrupt":
        trial.epoch++;
        session.interrupt();
        break;
      case "speech":
        if (msg.active) trial.epoch++;
        session.speech(msg.active);
        break;
      case "update":
        session.update(msg.context);
        break;
      case "fixture":
        if (trial.live) throw Error();
        session.event(msg.event);
        break;
      default:
        throw Error();
    }
  }
  socket.on("disconnect", () => {
    opening.clear();
    if (current) stop(current);
  });
  socket.on("gpt-live", (raw) => {
    try {
      if (Date.now() - windowStart >= 60000) {
        windowStart = Date.now();
        frames = 0;
        starts = 0;
      }
      if (++frames > 2400 || backlog >= 32) throw Error();
      const p = packet.parse(raw);
      if (p.index !== parts.length || (p.index && p.id !== assembling)) throw Error();
      assembling = p.id;
      parts.push(p.part);
      if (!p.last) return;
      const body = parts.join("");
      parts = [];
      const msg = command.parse(JSON.parse(body));
      if (msg.kind === "stop" && opening.delete(p.id)) return;
      if (msg.kind === "stop" && current?.id === p.id) {
        stop(current);
        return;
      }
      backlog++;
      queue = queue
        .then(() => handle(p.id, msg))
        .catch(() => {
          if (current?.id === p.id) stop(current, true);
          else output(p.id, { kind: "fault" });
        })
        .finally(() => {
          backlog--;
        });
    } catch {
      parts = [];
      if (current) stop(current, true);
    }
  });
}

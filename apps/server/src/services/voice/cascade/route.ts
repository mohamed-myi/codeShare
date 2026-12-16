import { type VoiceContext, voiceContext } from "@codeshare/shared";
import type { Socket } from "socket.io";
import { z } from "zod";
import { isLeavingRoom } from "../../../middleware/authMiddleware.js";
import type { RoomStore } from "../../../models/RoomStore.js";
import { coachTransport } from "../transport.js";
import { connect, credential, liveDial, type Pair } from "./flux.js";
import { localPeers, scenario } from "./offline.js";
import { stubCoach, Turns } from "./turns.js";

const id = z.uuid();
const count = z.int().nonnegative();
const common = { id, seq: count };
export const command = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("start"),
    live: z.boolean(),
    scenario,
    problemId: z.string().min(1).max(256),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("snapshot"),
    epoch: count,
    last: z.boolean(),
    data: z.instanceof(Buffer).refine((b) => b.length > 0 && b.length <= 8192),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("pcm"),
    data: z.instanceof(Buffer).refine((b) => b.length === 2560),
  }),
  z.strictObject({ ...common, kind: z.literal("interrupt"), epoch: count }),
  z.strictObject({ ...common, kind: z.literal("heard"), output: count }),
  z.strictObject({ ...common, kind: z.literal("stop") }),
]);
type Message = z.infer<typeof command>;
type Start = Extract<Message, { kind: "start" }>;
interface Scope {
  socketId: string;
  roomCode: string;
  problemId: string;
  origin?: string;
  allowed: string[];
}
interface Seat {
  roomCode: string;
  mode: string;
  problemId: string | null;
  interviewerEnabled: boolean;
  isEditorResetPending: boolean;
  users: { socketId: string | null; hasLeft: boolean }[];
}
export function authorized(scope: Scope, room?: Seat) {
  return (
    !!scope.origin &&
    scope.allowed.includes(scope.origin) &&
    room?.roomCode === scope.roomCode &&
    room.mode === "collaboration" &&
    room.problemId === scope.problemId &&
    !room.interviewerEnabled &&
    !room.isEditorResetPending &&
    room.users.length === 1 &&
    room.users[0].socketId === scope.socketId &&
    !room.users[0].hasLeft
  );
}

let sessions = 0;
class Session {
  private abort = new AbortController();
  private pair?: Pair;
  private turns?: Turns;
  private local?: Awaited<ReturnType<typeof localPeers>>;
  private seq = 1;
  private epoch = 0;
  private output = 0;
  private chunks: Buffer[] = [];
  private deadline = setTimeout(() => this.fail(), 900000);
  private idle = setTimeout(() => this.fail(), 15000);
  private check = setInterval(() => this.guard(), 150);
  private checking = false;
  private pending = 0;
  private queue = Promise.resolve();
  private scope: Scope;
  private lastFrame = 0;
  private complete = false;
  private publishing = false;
  private buffered = 0;
  private drain = () => {
    this.buffered = 0;
  };
  private joined = (room: string, member: string) => {
    if (room === this.scope.roomCode && member !== this.socket.id) this.fail();
  };
  constructor(
    private socket: Socket,
    private start: Start & Route,
  ) {
    sessions++;
    this.scope = {
      socketId: socket.id,
      roomCode: socket.data.roomCode,
      problemId: start.problemId,
      origin: socket.handshake.headers.origin,
      allowed: start.allowed,
    };
    socket.conn.on("drain", this.drain);
    socket.nsp.adapter.on("join-room", this.joined);
    this.guard();
  }
  private async valid() {
    const room = await this.start.roomStore.get(this.scope.roomCode);
    return (
      !this.abort.signal.aborted &&
      this.socket.connected &&
      !isLeavingRoom(this.socket) &&
      this.socket.data.roomCode === this.scope.roomCode &&
      this.socket.rooms.has(this.scope.roomCode) &&
      authorized(this.scope, room)
    );
  }
  private async guard() {
    if (this.checking) return;
    this.checking = true;
    try {
      if (!(await this.valid())) this.fail();
    } catch {
      this.fail();
    } finally {
      this.checking = false;
    }
  }
  private send(data: object) {
    if (this.abort.signal.aborted) return;
    if (++this.buffered > 96) {
      this.fail();
      return;
    }
    this.socket.emit("cascade:reply", { id: this.start.id, ...data });
  }
  fail = () => this.close(true);
  close(fault = false) {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    sessions--;
    this.socket.conn.off("drain", this.drain);
    this.socket.nsp.adapter.off("join-room", this.joined);
    clearTimeout(this.deadline);
    clearTimeout(this.idle);
    clearInterval(this.check);
    this.turns?.interrupt();
    this.pair?.close();
    this.local?.close();
    this.start.release();
    if (fault && this.socket.connected)
      this.socket.emit("cascade:reply", { id: this.start.id, kind: "fault" });
  }
  accept(msg: Message) {
    if (msg.id !== this.start.id) return;
    if (msg.kind === "stop") {
      this.close();
      return;
    }
    if (msg.seq !== this.seq++ || ++this.pending > 110) {
      this.fail();
      return;
    }
    this.queue = this.queue
      .then(async () => {
        if (this.abort.signal.aborted) return;
        if (!(await this.valid())) throw Error();
        await this.handle(msg);
        this.pending--;
      })
      .catch(this.fail);
  }
  private async handle(msg: Message) {
    if (msg.kind === "snapshot") {
      if (msg.epoch !== this.epoch + (this.turns ? 1 : 0) || this.chunks.length >= 144)
        throw Error();
      this.chunks.push(msg.data);
      if (!msg.last) return;
      const context = voiceContext.parse(JSON.parse(Buffer.concat(this.chunks).toString()));
      this.chunks = [];
      this.epoch = msg.epoch;
      if (!this.turns) await this.open(context);
      else this.turns.update(context);
      return;
    }
    if (!this.turns || !this.pair || this.chunks.length) throw Error();
    if (msg.kind === "pcm") {
      const now = Date.now();
      this.lastFrame = Math.max(this.lastFrame, now) + 80;
      if (this.lastFrame > now + 1600) throw Error();
      clearTimeout(this.idle);
      this.idle = setTimeout(this.fail, 5000);
      this.pair.input(msg.data);
      this.send({ kind: "ack" });
    } else if (msg.kind === "interrupt" && msg.epoch === this.epoch + 1) {
      this.epoch++;
      this.turns.interrupt();
    } else if (msg.kind === "heard") {
      if (this.complete && msg.output === this.output) this.turns.heard();
    } else throw Error();
  }
  private async publish(text: string, substantive: boolean) {
    const output = ++this.output;
    this.complete = false;
    this.publishing = true;
    try {
      if (!(await this.valid())) throw Error();
      if (output !== this.output || !this.publishing) return;
      this.publishing = false;
      this.send({ kind: "begin", epoch: this.epoch, output, text, substantive });
      if (!this.abort.signal.aborted) this.pair?.speak(text);
    } catch {
      this.fail();
    }
  }
  private async open(initial: VoiceContext) {
    const { live, scenario } = this.start;
    const signal = this.abort.signal;
    const local = live ? undefined : await localPeers(scenario);
    if (signal.aborted) {
      local?.close();
      return;
    }
    this.local = local;
    if (live) await credential("openai");
    const dial = local?.dial ?? liveDial(await credential("deepgram"));
    const send = live ? coachTransport({ credential: () => credential("openai") }) : stubCoach;
    if (!(await this.valid())) throw Error();
    this.turns = new Turns({
      initial,
      send: async (body, cancel) => {
        if (!(await this.valid())) throw Error();
        cancel.throwIfAborted();
        return send(body, cancel);
      },
      emit: (event) => this.send({ kind: "signal", event }),
      fail: this.fail,
      speak: (text, substantive) => {
        void this.publish(text, substantive);
      },
      cancel: () => {
        if (signal.aborted) return;
        if (this.publishing) {
          this.publishing = false;
          return;
        }
        this.send({ kind: "clear", output: this.output });
        this.pair?.cancel();
      },
    });
    this.pair = await connect({
      dial,
      signal,
      fail: this.fail,
      receive: (info) => this.turns?.receive(info),
      audio: (data) => this.send({ kind: "audio", epoch: this.epoch, output: this.output, data }),
      done: () => {
        this.complete = true;
        this.send({ kind: "done", epoch: this.epoch, output: this.output });
      },
    });
    if (!(await this.valid())) throw Error();
    this.send({ kind: "ready" });
  }
}
interface Route {
  roomStore: Pick<RoomStore, "get">;
  allowed: string[];
  release: () => void;
}
export function registerCascade(socket: Socket, options: Omit<Route, "release">) {
  let active: Session | undefined;
  let since = 0,
    requests = 0,
    starts = 0;
  socket.on("cascade", (raw: unknown) => {
    if (Date.now() - since >= 1000) {
      since = Date.now();
      requests = 0;
    }
    if (++requests > 180) {
      active?.fail();
      return;
    }
    const parsed = command.safeParse(raw);
    if (!parsed.success) {
      active?.fail();
      return;
    }
    const m = parsed.data;
    if (m.kind !== "start") {
      active?.accept(m);
      return;
    }
    if (active || m.seq !== 0 || sessions >= 8 || ++starts > 20) {
      socket.emit("cascade:reply", { kind: "fault", id: m.id });
      return;
    }
    active = new Session(socket, {
      ...m,
      ...options,
      release: () => {
        active = undefined;
      },
    });
  });
  socket.once("disconnect", () => active?.close());
}

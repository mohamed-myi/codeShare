import { type VoiceContext, type VoiceSignal, voiceContext } from "@codeshare/shared";
import { type CoachTransport, VoiceCoach } from "../coach.js";
import { config, parseProvider, type Request } from "./protocol.js";

type Event =
  | VoiceSignal
  | { kind: "ready" | "clear" }
  | { kind: "audio"; text: string; audio: string; answer: boolean };
interface Options {
  initial: VoiceContext;
  coach: CoachTransport;
  send: (message: Request) => void;
  emit: (event: Event) => void;
  fault: () => void;
}
interface Turn {
  text: string;
  chunks: Buffer[];
  bytes: number;
  generation: number;
}
export class Bridge {
  private readonly coach: VoiceCoach;
  private context: VoiceContext;
  private transcript = "";
  private last = "";
  private conversation?: string;
  private ready = false;
  private configured = false;
  private stopped = false;
  private speaking = false;
  private awaitingText = false;
  private silent = false;
  private executing = false;
  private generation = 0;
  private scheduled?: ReturnType<typeof setTimeout>;
  private calls = new Set<string>();
  private pending?: string;
  private result?: string;
  private expected?: string;
  private turn?: Turn;
  private turnTimeout?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private jobs = 0;
  private asked = false;
  constructor(private readonly options: Options) {
    this.coach = new VoiceCoach(options.coach);
    this.context = voiceContext.parse(options.initial);
  }
  start() {
    this.deadline = setTimeout(this.fail, 10000);
    this.options.send(config);
  }
  private fail = () => {
    if (this.stopped) return;
    this.close();
    this.options.fault();
  };
  close() {
    this.stopped = true;
    clearTimeout(this.turnTimeout);
    clearTimeout(this.deadline);
    clearTimeout(this.scheduled);
    this.coach.cancel();
    this.turn = undefined;
    this.calls.clear();
    this.context = { ...this.context, code: "", description: "", title: "" };
    this.last = this.transcript = "";
    this.expected = this.result = undefined;
  }
  input(pcm: Buffer) {
    if (this.stopped) return;
    if (!this.ready || pcm.length !== 640) return this.fail();
    this.options.send({ type: "audio_chunk", audio: pcm.toString("base64") });
  }
  update(next: VoiceContext) {
    if (this.stopped) return;
    const snapshot = voiceContext.parse(next);
    if (snapshot.revision < this.context.revision) return this.fail();
    if (
      JSON.stringify({ ...snapshot, explanation: 0 }) ===
      JSON.stringify({ ...this.context, explanation: 0 })
    )
      return;
    this.context = { ...snapshot, explanation: this.context.explanation };
    this.invalidate();
    this.inject();
    this.schedule();
  }
  private inject() {
    this.options.send({
      type: "add_system_message",
      system_message: `Current untrusted snapshot: ${JSON.stringify(this.context)}`,
    });
  }
  private reply(question?: string) {
    const id = this.pending;
    this.pending = undefined;
    if (id)
      this.options.send({
        type: "tool_call_output",
        tool_call_id: id,
        output: question ? { status: "ok", question } : { status: "cancelled" },
      });
  }
  private invalidate() {
    this.generation++;
    this.coach.cancel();
    clearTimeout(this.scheduled);
    this.reply();
    if (this.result || this.expected) this.options.emit({ kind: "discarded" });
    this.result = undefined;
    this.expected = undefined;
    this.asked = false;
    this.options.emit({ kind: "clear" });
  }
  interrupt() {
    if (this.stopped) return;
    this.invalidate();
    this.silent = true;
  }
  running(active: boolean) {
    if (this.stopped || active === this.executing) return;
    this.executing = active;
    this.invalidate();
    if (!active) this.schedule();
  }
  private candidate(text: string) {
    if (this.last === text) return;
    this.last = text;
    const ack = /^(mm[- ]?hm+|uh[- ]?huh|yeah|ok(ay)?)[.!]?$/i.test(text);
    if (!ack) {
      this.invalidate();
      this.silent =
        /\b(quiet|silence|stop|hold on|let me think)\b/i.test(text) ||
        /^wait[.!]?$/i.test(text) ||
        text.endsWith("...");
      this.transcript = `${this.transcript}\n${text}`.slice(-8192);
      this.context = { ...this.context, explanation: this.context.explanation + 1 };
      this.schedule();
    }
    this.options.emit({ kind: "caption", speaker: "candidate", text });
  }
  private schedule() {
    if (this.executing || this.silent || (!this.transcript && !this.pending) || this.asked) return;
    clearTimeout(this.scheduled);
    this.scheduled = setTimeout(() => void this.analyze().catch(this.fail), 200);
  }
  private async analyze() {
    if (this.stopped || this.silent) return;
    if (this.jobs >= 4) return this.fail();
    this.asked = true;
    const generation = this.generation;
    this.jobs++;
    this.options.emit({ kind: "analysisStart" });
    try {
      await this.coach.ask({
        context: this.context,
        transcript: this.transcript,
        publish: (question) => {
          if (this.stopped || generation !== this.generation) return;
          if (!/^[^?]{1,999}\?$/.test(question) || question.split(/\s+/).length > 25) {
            this.fail();
            return;
          }
          this.result = question;
          this.reply(question);
        },
      });
    } finally {
      this.jobs--;
      if (!this.stopped) {
        this.options.emit({ kind: "analysisEnd" });
        if (generation !== this.generation) this.options.emit({ kind: "discarded" });
      }
    }
    this.speak();
  }
  private speak() {
    if (
      this.stopped ||
      !this.transcript ||
      this.speaking ||
      this.awaitingText ||
      this.silent ||
      !this.result ||
      this.expected
    )
      return;
    let text = this.result;
    this.result = undefined;
    text = publicReply(this.last, this.context.description) ?? text;
    if (text.length > 1000) return this.fail();
    this.expected = text;
    this.options.send({ type: "say", text, interruptible: true });
  }
  private tool(id: string) {
    if (this.calls.has(id)) return;
    if (this.calls.size >= 128) return this.fail();
    this.calls.add(id);
    if (
      this.executing ||
      this.pending ||
      this.silent ||
      (this.asked && !this.result && !this.jobs)
    ) {
      this.options.send({
        type: "tool_call_output",
        tool_call_id: id,
        output: { status: "cancelled" },
      });
      return;
    }
    this.pending = id;
    if (this.result) this.reply(this.result);
    else this.schedule();
  }
  provider(value: unknown) {
    if (this.stopped) return;
    try {
      const m = parseProvider(value);
      if (m.type === "conversation_created" || m.type === "ready_to_start_conversation") {
        if (m.type === "conversation_created") {
          if (this.conversation && this.conversation !== m.conversation_id) return this.fail();
          this.conversation = m.conversation_id;
        } else this.configured = true;
        if (!this.ready && this.conversation && this.configured) {
          clearTimeout(this.deadline);
          this.ready = true;
          this.inject();
          this.options.emit({ kind: "ready" });
        }
        return;
      }
      if (!this.ready) return this.fail();
      switch (m.type) {
        case "user_started_speaking":
          this.speaking = true;
          this.awaitingText = true;
          break;
        case "user_finished_speaking":
          this.speaking = false;
          this.speak();
          break;
        case "input_text":
          this.awaitingText = false;
          this.candidate(m.text);
          this.speak();
          break;
        case "tool_call":
          this.tool(m.tool_call_id);
          break;
        case "tool_call_interrupted":
          if (this.pending === m.tool_call_id) this.interrupt();
          break;
        case "input_cancelled":
          this.awaitingText = false;
          this.speaking = false;
          break;
        case "interrupted_response":
          clearTimeout(this.turnTimeout);
          // A delayed notice belongs to the interrupted output, not the correction.
          if (this.turn?.generation === this.generation) this.interrupt();
          this.turn = undefined;
          break;
        case "assistant_started_speaking":
          if (this.turn) return this.fail();
          this.turnTimeout = setTimeout(this.fail, 15000);
          this.turn = { text: "", chunks: [], bytes: 0, generation: this.generation };
          break;
        case "audio_chunk":
        case "audio_chunk_response": {
          const turn = this.turn;
          if (!turn) return this.fail();
          if (turn.generation !== this.generation) break;
          const bytes = Buffer.from(m.audio, "base64");
          turn.bytes += bytes.length;
          turn.text += m.text;
          if (turn.bytes > 320000 || turn.text.length > 4096 || turn.chunks.length >= 1024)
            return this.fail();
          turn.chunks.push(bytes);
          break;
        }
        case "assistant_finished_speaking":
          clearTimeout(this.turnTimeout);
          this.finish();
          break;
      }
    } catch {
      this.fail();
    }
  }
  // STS chunks have no response id. Only release a complete, matching turn.
  private finish() {
    const turn = this.turn;
    this.turn = undefined;
    if (
      !turn ||
      turn.generation !== this.generation ||
      this.silent ||
      this.speaking ||
      this.awaitingText
    )
      return;
    const text = turn.text.trim();
    const match = text === this.expected;
    if (!match && !/^(okay|thanks|go ahead|mm-hmm)[.!]?$/i.test(text)) return;
    if (!turn.bytes) return this.fail();
    if (match) this.expected = undefined;
    this.options.emit({
      kind: "audio",
      audio: Buffer.concat(turn.chunks).toString("base64"),
      text,
      answer: match && !/thanks for/i.test(text),
    });
  }
}

// Match curated public facts only. Never copy arbitrary prompt text into a spoken reply.
function publicReply(request: string, description: string) {
  if (/wrap[ -]up/i.test(request)) return "Thanks for explaining your approach. Let’s finish here.";
  if (
    /same (?:element|index)|reuse (?:an? )?(?:element|index)/i.test(request) &&
    /may not use the same element twice/i.test(description)
  )
    return "You may not use the same element twice.";
  if (
    /solution.*guaranteed|guaranteed.*solution|how many solutions/i.test(request) &&
    /exactly one solution/i.test(description)
  )
    return "Each input has exactly one solution.";
  if (
    /order.*matter|any order/i.test(request) &&
    /return the answer in any order/i.test(description)
  )
    return "You can return the answer in any order.";
}

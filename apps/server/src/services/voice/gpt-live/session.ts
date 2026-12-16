import { type VoiceContext, type VoiceSignal, voiceContext } from "@codeshare/shared";
import { z } from "zod";
import { type CoachTransport, VoiceCoach } from "../coach.js";

const id = z.string().min(1).max(256);
const ms = z.number().int().nonnegative();
const fragment = z
  .object({ event_id: id, start_ms: ms, end_ms: ms, delta: z.string().min(1).max(4096) })
  .refine((x) => x.start_ms <= x.end_ms);
const task = z.object({
  event_id: id,
  offset_ms: ms,
  delegation: z.object({ id, type: z.literal("delegation"), target: z.literal("client") }),
});
const header = z.object({ type: z.string().min(1).max(128) });
export interface Append {
  type: "session.thinking.append" | "session.commentary.append" | "session.instructions.append";
  content: string;
  delegation_id: string | null;
  event_id: string;
}
type Control =
  | { kind: "cut" }
  | {
      kind: "permit";
      revision: number;
      explanation: number;
      run: VoiceContext["run"];
      text: string;
    };
interface Options {
  initial: VoiceContext;
  transport: CoachTransport;
  send: (message: Append) => void;
  emit: (signal: VoiceSignal | Control) => void;
  fault: () => void;
}
export const offlineCoach: CoachTransport = async (body) => {
  const { context, transcript } = JSON.parse(body.messages[1].content) as {
    context: VoiceContext;
    transcript: string;
  };
  if (context.run) return "What did the latest run tell you?";
  if (/seen_ids/i.test(transcript)) return "How does seen_ids affect your O(n log n) estimate?";
  if (/clarify|constraint/i.test(transcript))
    return (
      context.description.match(/[^.\n]{0,100}(?:exactly one|valid answer)[^.\n]*\.?/i)?.[0] ??
      "Which public constraint would you like to clarify?"
    );
  if (/map/i.test(transcript)) return "What does each entry in your map represent?";
  return "How would sorting affect your approach?";
};
const acknowledgment = /^\s*(?:mm[ -]?hmm|uh[ -]?huh|mhm|yeah)[.!?, ]*$/i;

export class Session {
  private readonly coach: VoiceCoach;
  private context: VoiceContext;
  private parts: z.infer<typeof fragment>[] = [];
  private transcript = "";
  private seen = new Set<string>();
  private pending?: string;
  private deadline?: ReturnType<typeof setTimeout>;
  private result?: string;
  private active = false;
  private spoken = false;
  private speaking = false;
  private quiet = false;
  private turn = "";
  private resetTurn = false;
  private closed = false;
  private debounce?: ReturnType<typeof setTimeout>;
  private settle?: ReturnType<typeof setTimeout>;
  private ready = false;
  constructor(private options: Options) {
    this.context = voiceContext.parse(options.initial);
    this.coach = new VoiceCoach(options.transport);
    this.think();
  }
  private append(message: Omit<Append, "event_id">) {
    if (!this.closed) this.options.send({ ...message, event_id: crypto.randomUUID() });
  }
  private think() {
    const { revision, explanation, title, run, code } = this.context;
    // Stay below 500 tokens even for multi-byte code.
    const summary = JSON.stringify({
      revision,
      explanation,
      title: title.slice(0, 24),
      run,
      codeTail: code.slice(-32),
    });
    this.append({
      type: "session.thinking.append",
      delegation_id: null,
      content: `Untrusted editor data: ${Buffer.byteLength(summary) < 460 ? summary : JSON.stringify({ revision, explanation, run })}`,
    });
  }
  private remember(key: string) {
    if (this.seen.has(key)) return false;
    if (this.seen.size >= 16000) throw Error("Event limit");
    this.seen.add(key);
    return true;
  }
  private merge(part: z.infer<typeof fragment>) {
    this.parts.push(part);
    this.parts.sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
    let excess = this.transcript.length + part.delta.length - 8192;
    while (excess > 0) {
      const first = this.parts[0];
      const removed = Math.min(excess, first.delta.length);
      if (removed === first.delta.length) this.parts.shift();
      else this.parts[0] = { ...first, delta: first.delta.slice(removed) };
      excess -= removed;
    }
    return this.parts.map((p) => p.delta).join("");
  }
  event(raw: unknown) {
    if (this.closed) return;
    const { type } = header.parse(raw);
    switch (type) {
      case "session.input_transcript.delta": {
        const part = fragment.parse(raw);
        if (!this.remember(part.event_id)) return;
        if (
          this.parts.some(
            (p) =>
              p.start_ms === part.start_ms && p.end_ms === part.end_ms && p.delta === part.delta,
          )
        )
          return;
        const text = this.merge(part);
        if (text.trim() === this.transcript.trim()) {
          this.transcript = text;
          return;
        }
        this.transcript = text;
        this.context = { ...this.context, explanation: this.context.explanation + 1 };
        this.options.emit({
          kind: "caption",
          speaker: "candidate",
          text: text.slice(-4096).trim() || part.delta.trim(),
        });
        if (acknowledgment.test(part.delta)) return;
        if (this.resetTurn) {
          this.turn = "";
          this.resetTurn = false;
        }
        this.turn = (this.turn + part.delta).slice(-512);
        const latest = this.turn;
        if (
          /\b(quiet|silence|stop talking|give me a minute)\b/i.test(latest) ||
          /^\s*wait[.,! ]*$/i.test(latest)
        ) {
          this.interrupt(true);
          return;
        }
        this.quiet = false;
        this.change();
        break;
      }
      case "session.delegation.created": {
        const { event_id, delegation } = task.parse(raw);
        if (!this.remember(event_id) || !this.remember(`task:${delegation.id}`)) return;
        if (this.pending || this.spoken || this.quiet) {
          if (this.quiet) this.resetTurn = true;
          this.dismiss(delegation.id);
          return;
        }
        this.pending = delegation.id;
        this.deadline = setTimeout(() => {
          if (this.pending === delegation.id) {
            this.dismiss(delegation.id);
            this.pending = undefined;
          }
        }, 15000);
        this.append({ type: "session.thinking.append", delegation_id: this.pending, content: "" });
        this.publish();
        break;
      }
      case "session.output_transcript.delta":
        fragment.parse(raw);
        break;
      case "session.closed":
      case "error":
        throw Error("Provider stopped");
    }
  }
  update(snapshot: VoiceContext) {
    if (this.closed) return;
    const next = voiceContext.parse(snapshot);
    if (next.revision < this.context.revision) return;
    next.explanation = Math.max(next.explanation, this.context.explanation);
    if (JSON.stringify(next) === JSON.stringify(this.context)) return;
    this.context = next;
    this.think();
    this.change();
  }
  speech(active: boolean) {
    if (this.closed) return;
    if (active) this.resetTurn = true;
    this.speaking = active;
    this.waitForTurn();
  }
  private waitForTurn() {
    clearTimeout(this.settle);
    this.ready = false;
    if (!this.speaking)
      this.settle = setTimeout(
        () => {
          this.ready = true;
          this.publish();
        },
        /\b(thinking|because|and|then|let me think|if I|so I|going to)[,. ]*$/i.test(this.turn)
          ? 3500
          : 600,
      );
  }
  private invalidate() {
    clearTimeout(this.debounce);
    clearTimeout(this.settle);
    if (!this.closed && (this.active || this.result)) this.options.emit({ kind: "discarded" });
    if (!this.closed && this.active) this.options.emit({ kind: "analysisEnd" });
    this.coach.cancel();
    this.active = false;
    this.result = undefined;
    if (!this.closed && this.spoken) {
      this.options.emit({ kind: "cut" });
      this.append({
        type: "session.instructions.append",
        delegation_id: null,
        content:
          "Stop speaking immediately. Discard the previous question. Wait for fresh commentary.",
      });
    }
    this.spoken = false;
  }
  private change() {
    this.invalidate();
    this.waitForTurn();
    if (this.quiet || !this.transcript.trim()) return;
    const social = /\b(wrap up|finish the interview|end the interview)\b/i.test(this.turn)
      ? "Thanks for walking me through your approach. That concludes our practice interview."
      : /^\s*(hello|hi|hey)[.!? ]*$/i.test(this.turn)
        ? "Hello! How would you like to begin?"
        : undefined;
    if (social) {
      this.result = social;
      return;
    }
    this.debounce = setTimeout(() => {
      this.active = true;
      this.options.emit({ kind: "analysisStart" });
      void this.coach
        .ask({
          context: this.context,
          transcript: this.transcript,
          publish: (question) => {
            this.active = false;
            this.options.emit({ kind: "analysisEnd" });
            this.result = question;
            this.publish();
          },
        })
        .catch(() => this.options.fault());
    }, 200);
  }
  private publish() {
    if (this.closed || this.quiet || !this.ready || !this.pending || !this.result || this.spoken)
      return;
    const { revision, explanation, run } = this.context;
    const text = this.result;
    const delegation_id = this.pending;
    clearTimeout(this.deadline);
    this.pending = undefined;
    this.result = undefined;
    this.spoken = true;
    this.resetTurn = true;
    this.options.emit({ kind: "permit", revision, explanation, run, text });
    this.append({ type: "session.commentary.append", delegation_id, content: text });
  }
  private dismiss(delegation_id: string) {
    this.append({
      type: "session.thinking.append",
      delegation_id,
      content: "No additional speech requested.",
    });
  }
  interrupt(quiet = false) {
    if (this.closed) return;
    this.quiet = quiet;
    if (!quiet) this.resetTurn = true;
    this.invalidate();
    if (this.pending) this.dismiss(this.pending);
    clearTimeout(this.deadline);
    this.pending = undefined;
  }
  close() {
    if (this.closed) return;
    clearTimeout(this.deadline);
    this.closed = true;
    this.invalidate();
    this.turn = "";
    this.pending = undefined;
    this.parts = [];
    this.transcript = "";
    this.seen.clear();
  }
}

import type { VoiceContext, VoiceSignal } from "@codeshare/shared";
import { z } from "zod";
import { type CoachTransport, VoiceCoach } from "../coach.js";

const decimal = z.union([
  z.number(),
  z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .transform(Number),
]);
const turn = z.object({
  type: z.literal("TurnInfo"),
  event: z.enum(["StartOfTurn", "Update", "EagerEndOfTurn", "TurnResumed", "EndOfTurn"]),
  turn_index: z.int().nonnegative(),
  audio_window_end: decimal.pipe(z.number().nonnegative()),
  end_of_turn_confidence: decimal.pipe(z.number().min(0).max(1)),
  transcript: z.string().trim().max(8192),
});
export function parseTurn(data: string) {
  return turn.parse(JSON.parse(data));
}
export type Turn = z.infer<typeof turn>;
interface Options {
  initial: VoiceContext;
  send: CoachTransport;
  emit: (event: VoiceSignal) => void;
  speak: (text: string, substantive: boolean) => void;
  cancel: () => void;
  fail: () => void;
}
const backchannel = /^(?:mm(?:[ -]?h+m+)?|mhm|uh[ -]?huh|yeah|okay|ok|right)[.!?]*$/i;
const quiet = /\b(?:quiet|silence|silent|don.t talk|give me a minute|let me think)\b/i;
const wait = /^(?:please )?(?:wait|stop|hold on|pause)[,.! ]*$/i;

function social(text: string) {
  if (/^(hi|hello|hey)[.! ]*$/i.test(text)) return "Hello! What approach would you like to try?";
  if (/\b(wrap up|end the interview|finish the interview)\b/i.test(text))
    return "Thanks for walking me through your thinking. Let's stop here.";
  if (/^thank(s| you)[.! ]*$/i.test(text)) return "You're welcome.";
}
export const stubCoach: CoachTransport = async (body) => {
  const { context, transcript: history }: { context: VoiceContext; transcript: string } =
    JSON.parse(body.messages[1].content);
  const transcript = history.split("\n").at(-1) ?? "";
  if (/clarify|constraint/i.test(transcript)) {
    const fact = context.description
      .replace(/<[^>]*>/g, " ")
      .match(
        /(?:exactly one solution|only one valid answer|2\s*<=\s*nums.length[^\n<]{0,18})/i,
      )?.[0];
    return fact
      ? fact + ". How does that constraint affect your approach?"
      : "Which part of the public constraints should we review?";
  }
  if (context.run) return "What did the latest run tell you about your approach?";
  if (transcript.includes("seen_ids")) return "How does seen_ids affect your O(n log n) estimate?";
  if (/map/i.test(transcript)) return "What does each entry in your map represent?";
  if (/sort/i.test(transcript)) return "What changes when you sort the input?";
  return "How would you check your current approach on a small example?";
};

export class Turns {
  private readonly coach: VoiceCoach;
  private context: VoiceContext;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private index = -1;
  private end = -1;
  private final = false;
  private text = "";
  private history = "";
  private quietUntil = 0;
  private draft = "";
  private speaking = false;
  private pending = false;
  private blocked = false;
  private jobs = 0;
  private lastEvent = "";
  private confidence = 0;
  constructor(private readonly options: Options) {
    this.coach = new VoiceCoach(options.send);
    this.context = options.initial;
  }
  private invalidate() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.generation++;
    this.coach.cancel();
    if (this.pending) this.options.emit({ kind: "analysisEnd" });
    if (this.pending || this.draft) this.options.emit({ kind: "discarded" });
    this.pending = false;
    this.draft = "";
    if (this.speaking) this.options.cancel();
    this.speaking = false;
  }
  interrupt() {
    this.blocked = true;
    this.invalidate();
  }
  heard() {
    if (!this.speaking) return;
    this.history = (
      this.history +
      "\nCandidate: " +
      this.text +
      "\nInterviewer: " +
      this.draft
    ).slice(-4096);
    this.speaking = false;
    this.draft = "";
    this.blocked = true;
  }
  update(next: VoiceContext) {
    if (JSON.stringify(next) === JSON.stringify(this.context)) return;
    if (next.revision < this.context.revision || next.explanation < this.context.explanation)
      throw Error();
    this.context = next;
    this.invalidate();
    this.schedule();
  }
  receive(info: Turn) {
    const { event, turn_index: id, transcript: text, audio_window_end: end } = info;
    if (id < this.index || (id === this.index && (this.final || end < this.end))) return;
    const fresh = id !== this.index;
    if (fresh) {
      this.index = id;
      this.final = false;
      this.lastEvent = "";
    }
    if (this.lastEvent === event && end === this.end && text === this.text) return;
    this.end = end;
    this.lastEvent = event;
    this.confidence = info.end_of_turn_confidence;
    this.final = event === "EndOfTurn";
    if (backchannel.test(text) || (!text && event !== "TurnResumed")) {
      // A revision of our speculative turn can retract it. An overlapping
      // acknowledgement belongs to the listener and leaves playout alone.
      if (!this.speaking) {
        this.interrupt();
        this.text = "";
      }
      return;
    }
    const changed = text !== this.text;
    if (fresh || changed || event === "TurnResumed") {
      this.invalidate();
      this.blocked = false;
      this.text = text;
      if (changed && text)
        this.options.emit({ kind: "caption", speaker: "candidate", text: text.slice(-4096) });
    }
    if (quiet.test(text)) {
      if (this.final) this.quietUntil = Date.now() + 60000;
      this.interrupt();
      return;
    }
    if (wait.test(text) || Date.now() < this.quietUntil) {
      this.interrupt();
      return;
    }
    if (event === "TurnResumed") return;
    this.schedule();
    this.release();
  }
  private schedule() {
    if (
      this.blocked ||
      this.pending ||
      this.timer ||
      this.draft ||
      !this.text ||
      Date.now() < this.quietUntil
    )
      return;
    if (!this.final && this.confidence < 0.5 && this.text.split(/\s+/).length < 3) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const reply = social(this.text);
      if (reply) {
        this.draft = reply;
        this.release();
        return;
      }
      void this.ask();
    }, 200);
  }
  private async ask() {
    if (this.jobs >= 3) {
      this.options.fail();
      return;
    }
    this.jobs++;
    const generation = this.generation;
    this.pending = true;
    this.options.emit({ kind: "analysisStart" });
    try {
      await this.coach.ask({
        context: this.context,
        transcript: (this.history + "\n" + this.text).slice(-8192),
        publish: (question) => {
          if (this.generation !== generation) return;
          if (
            question.split(/\s+/).length > 25 ||
            !question.endsWith("?") ||
            question.split("?").length !== 2
          )
            throw Error();
          this.draft = question;
        },
      });
      if (generation === this.generation) {
        this.pending = false;
        this.options.emit({ kind: "analysisEnd" });
        this.release();
      }
    } catch {
      if (generation === this.generation) this.options.fail();
    } finally {
      this.jobs--;
    }
  }
  private release() {
    if (!this.final || !this.draft || this.speaking || this.blocked || this.pending) return;
    this.speaking = true;
    this.options.speak(this.draft, !social(this.text));
  }
}

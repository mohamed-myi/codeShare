import type { VoiceSignal } from "@codeshare/shared";

export const scenarios = [
  {
    id: "correction",
    cue: "Start with sorting, then switch to a map before finishing the sentence.",
  },
  { id: "pause", cue: "Pause for 3 seconds in the middle of an explanation, then continue." },
  { id: "quiet", cue: "Ask for a quiet minute and keep typing for 60 seconds." },
  { id: "acknowledge", cue: "Say mm-hmm during a question. Let the interviewer finish." },
  { id: "interrupt", cue: "Say wait, I changed that while the interviewer speaks." },
  { id: "edit", cue: "Change the code and run it while the last analysis is pending." },
  { id: "identifier", cue: "Spell out seen_ids and explain O(n log n) aloud." },
  { id: "clarify", cue: "Ask for a constraint clarification without asking for a solution." },
] as const;

export interface Mark {
  kind:
    | Exclude<VoiceSignal["kind"], "caption">
    | "interrupt"
    | "edit"
    | "run"
    | "candidateCaption"
    | "stop"
    | "start";
  ms: number;
  usd?: number;
}

export function summarize(events: readonly Mark[]) {
  const soundMs: number[] = [],
    answerMs: number[] = [],
    yieldMs: number[] = [];
  let start: number | undefined,
    interrupt: number | undefined,
    hadSound = false;
  let unanswered = 0,
    earlyStarts = 0,
    usd: number | null = null,
    speaking = false;
  for (const e of events) {
    switch (e.kind) {
      case "speechStart":
        speaking = true;
        start = undefined;
        break;
      case "analysisStart":
        if (speaking) earlyStarts++;
        break;
      case "speechEnd":
        speaking = false;
        start = e.ms;
        hadSound = false;
        unanswered++;
        break;
      case "sound":
        if (start !== undefined && !hadSound) {
          soundMs.push(e.ms - start);
          hadSound = true;
        }
        break;
      case "answer":
        if (start !== undefined) {
          answerMs.push(e.ms - start);
          start = undefined;
          unanswered--;
        }
        break;
      case "interrupt":
        interrupt = e.ms;
        break;
      case "silenced":
        if (interrupt !== undefined) {
          yieldMs.push(e.ms - interrupt);
          interrupt = undefined;
        }
        break;
      case "usage":
        usd = (usd ?? 0) + (e.usd ?? 0);
        break;
    }
  }
  return { soundMs, answerMs, yieldMs, unanswered, earlyStarts, usd };
}

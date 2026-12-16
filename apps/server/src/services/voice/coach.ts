import { VoiceAnalysis, type VoiceContext, voicePolicy } from "@codeshare/shared";
import { z } from "zod";

interface CoachInput {
  context: VoiceContext;
  transcript: string;
  publish: (question: string, snapshot: VoiceContext) => void;
}
function request(context: VoiceContext, transcript: string) {
  return {
    model: "gpt-4.1-mini-2025-04-14",
    temperature: 0,
    max_completion_tokens: 96,
    store: false,
    messages: [
      {
        role: "system",
        content:
          voicePolicy +
          " Return just one useful spoken follow-up question in at most 25 words. Focus on the latest explanation and code.",
      },
      { role: "user", content: JSON.stringify({ context, transcript }) },
    ],
  } as const;
}
export type CoachTransport = (
  body: ReturnType<typeof request>,
  signal: AbortSignal,
) => Promise<string>;

// Each session owns one coach. Adapters decide when speech is appropriate.
export class VoiceCoach {
  private readonly jobs = new VoiceAnalysis();
  constructor(private readonly send: CoachTransport) {}
  cancel() {
    this.jobs.cancel();
  }
  async ask({ context, transcript, publish }: CoachInput) {
    const speech = z.string().max(8192).parse(transcript);
    await this.jobs.run({
      context,
      publish,
      work: (snapshot, signal) => this.send(request(snapshot, speech), signal),
    });
  }
}

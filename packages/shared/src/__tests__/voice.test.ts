import { describe, expect, it, vi } from "vitest";
import { VoiceAnalysis, voiceContext, voiceSignal } from "../voice.js";

const context = {
  revision: 0,
  explanation: 0,
  title: "Pairs",
  description: "Find a pair",
  code: "",
  run: null,
};
describe("interview analysis", () => {
  it("rejects extra fields, invalid counts, and malformed events", () => {
    for (const value of [
      null,
      {},
      { ...context, solution: "private" },
      { ...context, revision: -1 },
      { ...context, run: { passed: 4, total: 3 } },
    ]) {
      expect(voiceContext.safeParse(value).success).toBe(false);
    }
    expect(voiceSignal.safeParse({ kind: "usage", usd: -1 }).success).toBe(false);
    expect(voiceSignal.safeParse({ kind: "caption", speaker: "candidate", text: "" }).success).toBe(
      false,
    );
  });
  it("rejects late work after a correction or an edit, even if the worker ignores abort", async () => {
    const jobs = new VoiceAnalysis();
    const publish = vi.fn();
    const work = vi.fn(async () => "question");
    const a = jobs.run({ context, work, publish });
    const b = jobs.run({ context: { ...context, explanation: 1 }, work, publish });
    const latest = { ...context, explanation: 1, revision: 1, code: "map" };
    const c = jobs.run({ context: latest, work, publish });
    await Promise.all([a, b, c]);
    expect(publish).toHaveBeenCalledExactlyOnceWith("question", latest);
    const d = jobs.run({ context: latest, work, publish });
    jobs.cancel();
    await d;
    expect(publish).toHaveBeenCalledTimes(1);
  });
  it("surfaces current failures", async () => {
    await expect(
      new VoiceAnalysis().run({
        context,
        work: async () => {
          throw Error("offline");
        },
        publish: vi.fn(),
      }),
    ).rejects.toThrow("offline");
  });
});

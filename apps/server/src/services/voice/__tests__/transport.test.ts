import { expect, it, vi } from "vitest";
import { VoiceCoach } from "../coach.js";
import { coachTransport } from "../transport.js";

const context = {
  revision: 1,
  explanation: 0,
  title: "Pairs",
  description: "Find pairs",
  code: "a",
  run: null,
};
it("sends validated coach context to the fixed backend only, with cancellation", async () => {
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: "Why?" } }] }),
  );
  const publish = vi.fn();
  const coach = new VoiceCoach(
    coachTransport({ credential: async () => crypto.randomUUID(), post }),
  );
  await coach.ask({ context, transcript: "", publish });
  expect(post).toHaveBeenCalledWith(
    "https://api.openai.com/v1/chat/completions",
    expect.objectContaining({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) }),
  );
  expect(publish).toHaveBeenCalledWith("Why?", context);
});
it.each([
  Response.json({ choices: [] }),
  new Response("private detail", { status: 429 }),
  new Response("private detail"),
])("hides malformed and unsuccessful responses", async (response) => {
  const coach = new VoiceCoach(
    coachTransport({ credential: async () => crypto.randomUUID(), post: async () => response }),
  );
  const publish = vi.fn();
  await expect(coach.ask({ context, transcript: "", publish })).rejects.toMatchObject({
    dependency: "openai",
    operation: "voice_coach",
    message: "Voice analysis unavailable",
  });
  expect(publish).not.toHaveBeenCalled();
});

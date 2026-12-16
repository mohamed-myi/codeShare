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
  const body = JSON.parse(String(post.mock.calls[0][1].body));
  expect(body).toMatchObject({
    model: "gpt-6-luna",
    reasoning_effort: "none",
    max_completion_tokens: 96,
    store: false,
  });
  expect(body).not.toHaveProperty("temperature");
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

it("reports model access denial without falling back or retrying", async () => {
  const post = vi.fn(async () => new Response("private detail", { status: 403 }));
  const publish = vi.fn();
  const coach = new VoiceCoach(
    coachTransport({ credential: async () => crypto.randomUUID(), post }),
  );
  await expect(coach.ask({ context, transcript: "map", publish })).rejects.toMatchObject({
    statusCode: 403,
    errorType: "http_error",
    message: "Voice analysis unavailable",
  });
  expect(post).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
});

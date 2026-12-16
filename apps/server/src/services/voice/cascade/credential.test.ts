import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readVoiceKey } from "../credentials.js";
import { credential } from "./flux.js";

vi.mock("../credentials.js", () => ({ readVoiceKey: vi.fn() }));

it("uses the shared deepgram credential and keeps the existing Linux mount", async () => {
  const key = randomUUID();
  vi.mocked(readVoiceKey).mockResolvedValueOnce(key);
  expect(await credential("deepgram")).toBe(key);
  expect(readVoiceKey).toHaveBeenLastCalledWith({ provider: "deepgram", file: "cascade-deepgram" });
});
it("uses the shared openai credential and keeps the existing Linux mount", async () => {
  const key = randomUUID();
  vi.mocked(readVoiceKey).mockResolvedValueOnce(key);
  expect(await credential("openai")).toBe(key);
  expect(readVoiceKey).toHaveBeenLastCalledWith({ provider: "openai", file: "cascade-openai" });
});

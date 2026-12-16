import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readVoiceKey } from "../credentials.js";
import { credential } from "./live.js";

vi.mock("../credentials.js", () => ({ readVoiceKey: vi.fn() }));

it("uses the shared phonic credential and keeps the existing Linux mount", async () => {
  const key = randomUUID();
  vi.mocked(readVoiceKey).mockResolvedValueOnce(key);
  expect(await credential("phonic")).toBe(key);
  expect(readVoiceKey).toHaveBeenLastCalledWith({ provider: "phonic", file: "codeshare-phonic" });
});
it("uses the shared openai credential and keeps the existing Linux mount", async () => {
  const key = randomUUID();
  vi.mocked(readVoiceKey).mockResolvedValueOnce(key);
  expect(await credential("openai")).toBe(key);
  expect(readVoiceKey).toHaveBeenLastCalledWith({ provider: "openai", file: "codeshare-openai" });
});

import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { checkAccess, setupKeys } from "../../../scripts/voiceKeys.js";
import { readVoiceKey, saveVoiceKey } from "../credentials.js";

const fake = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), file: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: fake.write, execFile: fake.read }));
vi.mock("node:fs/promises", () => ({ readFile: fake.file }));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("uses the same OpenAI Keychain item from every branch and verifies the write", async () => {
  const key = randomUUID();
  fake.read.mockImplementation((_app, _args, _options, done) => done(null, `${key}\n`));
  await saveVoiceKey("openai", key);
  expect(fake.write).toHaveBeenCalledTimes(1);
  const [executable, args, options] = fake.write.mock.calls[0];
  expect(executable).toBe("/usr/bin/security");
  expect(args).toEqual(["-i"]);
  expect(options.input).toContain("-a openai -s com.codeshare.voice");
  expect(options.input).toContain(key);
  expect(options.stdio).toEqual(["pipe", "ignore", "ignore"]);
  expect(
    await readVoiceKey({ provider: "openai", file: "codeshare-gpt-live", platform: "darwin" }),
  ).toBe(key);
  expect(
    await readVoiceKey({ provider: "openai", file: "cascade-openai", platform: "darwin" }),
  ).toBe(key);
  expect(fake.file).not.toHaveBeenCalled();
  expect(
    fake.read.mock.calls.every(
      (call) => call[1].join(" ") === "find-generic-password -a openai -s com.codeshare.voice -w",
    ),
  ).toBe(true);
});
it("uses the existing mounts on Linux", async () => {
  const key = randomUUID();
  fake.file.mockResolvedValue(`${key}\n`);
  expect(
    await readVoiceKey({ provider: "deepgram", file: "cascade-deepgram", platform: "linux" }),
  ).toBe(key);
  expect(fake.file).toHaveBeenCalledWith("/run/secrets/cascade-deepgram", "utf8");
  expect(fake.read).not.toHaveBeenCalled();
});
it.each([
  "",
  " ",
  "a\nb",
  "a b",
  "a".repeat(1025),
  '"bad"',
  "a\\b",
])("rejects invalid key material before storage", async (key) => {
  await expect(saveVoiceKey("phonic", key)).rejects.toThrow();
  expect(fake.write).not.toHaveBeenCalled();
});
it("reports an unconfirmed write without disclosing provider output", async () => {
  const value = randomUUID();
  fake.read.mockImplementation((_exe, _args, _options, done) => done(null, randomUUID()));
  await expect(saveVoiceKey("openai", value)).rejects.toThrow("Keychain");
  fake.write.mockImplementation(() => {
    throw Error(value);
  });
  await expect(saveVoiceKey("openai", value)).rejects.toThrow("Keychain");
});
it("prompts once per provider, skips empty inputs and keeps secrets out of messages", async () => {
  const value = randomUUID();
  const ask = vi
    .fn()
    .mockResolvedValueOnce(value)
    .mockResolvedValueOnce("")
    .mockResolvedValueOnce(value);
  const write = vi.fn(),
    save = vi.fn();
  await setupKeys({ ask, write, save });
  expect(ask).toHaveBeenCalledTimes(3);
  expect(save.mock.calls).toEqual([
    ["openai", value],
    ["phonic", value],
  ]);
  expect(JSON.stringify(write.mock.calls)).not.toContain(value);
});
it("only queries provider metadata and blocks redirects", async () => {
  const get = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", get);
  for (const provider of ["openai", "deepgram", "phonic"] as const)
    await checkAccess(provider, randomUUID());
  expect(get.mock.calls.map((call) => call[0])).toEqual([
    "https://api.openai.com/v1/models/gpt-6-luna",
    "https://api.openai.com/v1/models/gpt-live-1.1",
    "https://api.deepgram.com/v1/auth/token",
    "https://api.phonic.ai/v1/projects",
  ]);
  expect(get).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ method: "GET", redirect: "error" }),
  );
});
it("reports denied access and network errors without revealing the key or response", async () => {
  const value = randomUUID();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(value, { status: 403 }))
      .mockRejectedValueOnce(Error(value)),
  );
  const result = await checkAccess("openai", value);
  expect(result.join(" ")).toContain("403");
  expect(result.join(" ")).toContain("unreachable");
  expect(result.join(" ")).not.toContain(value);
});

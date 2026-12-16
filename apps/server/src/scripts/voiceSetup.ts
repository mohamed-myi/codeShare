import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import {
  type Provider,
  providers,
  readVoiceKey,
  saveVoiceKey,
} from "../services/voice/credentials.js";
import { checkAccess, setupKeys } from "./voiceKeys.js";

function write(message: string) {
  stdout.write(`${message}\n`);
}
async function verify(selected: readonly Provider[]) {
  for (const provider of selected) {
    try {
      const key =
        provider === "deepgram"
          ? await readVoiceKey({ provider, file: "cascade-deepgram" })
          : provider === "phonic"
            ? await readVoiceKey({ provider, file: "codeshare-phonic" })
            : await readVoiceKey({ provider, file: "codeshare-openai" });
      for (const line of await checkAccess(provider, key)) write(line);
    } catch {
      write(`${provider} unavailable in Keychain.`);
    }
  }
  write("These checks test API access only. They do not start voice sessions.");
}
async function main() {
  if (process.platform !== "darwin")
    return fail("Use this command on macOS. Linux uses mounted secrets.");
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--check") return verify(providers);
  if (args.length)
    return fail("Use pnpm voice:setup with no arguments. Never pass a key on the command line.");
  if (!stdin.isTTY || !stdout.isTTY)
    return fail("Open Terminal to run voice setup. Piped input is disabled.");
  write("CodeShare voice setup · macOS Keychain");
  write(
    "Input is hidden. Paste one key at a time and press Return. A new key replaces the saved one.",
  );
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const terminal = createInterface({
    input: stdin,
    output: silent,
    terminal: true,
    historySize: 0,
  });
  const abort = new AbortController();
  terminal.on("SIGINT", () => abort.abort());
  terminal.on("close", () => abort.abort());
  const ask = async (prompt: string) => {
    stdout.write(prompt);
    try {
      return await terminal.question("", { signal: abort.signal });
    } finally {
      stdout.write("\n");
    }
  };
  try {
    const { saved, failed } = await setupKeys({ ask, write, save: saveVoiceKey });
    if (failed) process.exitCode = 1;
    if (
      saved.length &&
      /^y(es)?$/i.test(
        (await ask("Check newly saved keys with their providers now? (y/N) > ")).trim(),
      )
    ) {
      terminal.close();
      await verify(saved);
    }
  } finally {
    terminal.close();
  }
}
function fail(message: string) {
  write(message);
  process.exitCode = 1;
}
main().catch(() => fail("Setup stopped. Keys already saved are kept."));

import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

export const providers = ["openai", "deepgram", "phonic"] as const;
export type Provider = (typeof providers)[number];
const service = "com.codeshare.voice";
const security = "/usr/bin/security";
type Source = (
  | { provider: "openai"; file: "codeshare-gpt-live" | "codeshare-openai" | "cascade-openai" }
  | { provider: "deepgram"; file: "cascade-deepgram" }
  | { provider: "phonic"; file: "codeshare-phonic" }
) & { platform?: NodeJS.Platform };

function validate(provider: Provider, key: string) {
  // security -i reads commands from stdin. Only accept a single unquoted token.
  if (!providers.includes(provider) || !/^[a-zA-Z0-9._+/=-]{1,1024}$/.test(key))
    throw Error("Invalid credential");
  return key;
}
function keychain(provider: Provider): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!providers.includes(provider)) return reject(Error("Unknown provider"));
    execFile(
      security,
      ["find-generic-password", "-a", provider, "-s", service, "-w"],
      { encoding: "utf8", timeout: 15000, maxBuffer: 4096 },
      (error, stdout) => {
        if (error) return reject(Error("Keychain lookup failed"));
        resolve(stdout.trim());
      },
    );
  });
}
export async function readVoiceKey({ provider, file, platform = process.platform }: Source) {
  const raw =
    platform === "darwin"
      ? await keychain(provider)
      : (await readFile(`/run/secrets/${file}`, "utf8")).trim();
  return validate(provider, raw);
}

export async function saveVoiceKey(provider: Provider, key: string) {
  validate(provider, key);
  try {
    // Passing -w and its value as process arguments exposes the credential in process listings.
    execFileSync(security, ["-i"], {
      input: `add-generic-password -U -a ${provider} -s ${service} -w ${key}\n`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 30000,
    });
    if ((await keychain(provider)) === key) return;
  } catch {
    // Subprocess errors can include sensitive diagnostics.
  }
  throw Error("Keychain did not confirm the save");
}

import { type Provider, providers } from "../services/voice/credentials.js";

interface Setup {
  ask: (prompt: string) => Promise<string>;
  write: (message: string) => void;
  save: (provider: Provider, value: string) => Promise<void>;
}
const labels = { openai: "OpenAI", deepgram: "Deepgram", phonic: "Phonic" };
const targets = {
  openai: [
    "https://api.openai.com/v1/models/gpt-6-luna",
    "https://api.openai.com/v1/models/gpt-live-1.1",
  ],
  deepgram: ["https://api.deepgram.com/v1/auth/token"],
  phonic: ["https://api.phonic.ai/v1/projects"],
} as const;

export async function checkAccess(provider: Provider, value: string) {
  const authorization = (provider === "deepgram" ? "Token " : "Bearer ") + value;
  return Promise.all(
    targets[provider].map(async (url) => {
      const name = provider === "openai" ? url.split("/").at(-1) : labels[provider];
      try {
        const response = await fetch(url, {
          method: "GET",
          headers: { Authorization: authorization },
          redirect: "error",
          signal: AbortSignal.timeout(7000),
        });
        await response.body?.cancel();
        return `${name} — ${response.ok ? "accessible" : `check failed (HTTP ${response.status})`}`;
      } catch {
        return `${name} — unreachable`;
      }
    }),
  );
}
export async function setupKeys({ ask, write, save }: Setup) {
  const saved: Provider[] = [];
  let failed = false;
  for (const provider of providers) {
    const value = (await ask(`${labels[provider]} API key (Return to skip) > `)).trim();
    if (!value) {
      write(`${labels[provider]} unchanged.`);
      continue;
    }
    try {
      await save(provider, value);
      saved.push(provider);
      write(`${labels[provider]} saved and verified in Keychain.`);
    } catch {
      failed = true;
      write(
        `${labels[provider]} could not be saved. Check the key and unlock your login Keychain, then retry.`,
      );
    }
  }
  return { saved, failed };
}

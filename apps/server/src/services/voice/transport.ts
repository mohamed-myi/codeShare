import { z } from "zod";
import { DependencyError } from "../../lib/dependencyError.js";
import type { CoachTransport } from "./coach.js";

interface Backend {
  credential: () => Promise<string>;
  post?: (url: string, init: RequestInit) => Promise<Response>;
}
const answer = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().trim().min(1).max(4096) }) }))
    .length(1),
});
const endpoint = "https://api.openai.com/v1/chat/completions";

export function coachTransport({ credential, post = fetch }: Backend): CoachTransport {
  return async (body, cancel) => {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(8000)]);
    let statusCode: number | undefined;
    try {
      const key = z
        .string()
        .min(1)
        .max(1024)
        .regex(/^[!-~]+$/)
        .parse(await credential());
      signal.throwIfAborted();
      const response = await post(endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      statusCode = response.status;
      if (response.ok) return answer.parse(await response.json()).choices[0].message.content;
      await response.body?.cancel();
    } catch {
      // Credentials and provider errors can contain private content. Report only the status.
      cancel.throwIfAborted();
    }
    throw new DependencyError({
      dependency: "openai",
      operation: "voice_coach",
      message: "Voice analysis unavailable",
      statusCode,
      isTimeout: signal.aborted,
      errorType: signal.aborted
        ? "timeout"
        : statusCode === undefined
          ? "unavailable"
          : statusCode >= 400
            ? "http_error"
            : "invalid_response",
    });
  };
}

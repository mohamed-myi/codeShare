import { DependencyError } from "./dependencyError.js";

/**
 * Reads an OpenAI-compatible chat-completions SSE stream and yields content
 * deltas. Shared by every client that speaks the OpenAI wire format
 * (Groq, OpenAI).
 */
export async function* readChatCompletionStream(
  response: Response,
  dependency: string,
): AsyncGenerator<string> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

      const frames = buffer.split("\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const line = frame.trim();
        if (!line.startsWith("data: ")) {
          continue;
        }

        const data = line.slice(6);
        if (data === "[DONE]") return;

        try {
          const parsed = JSON.parse(data);
          const content = parsed.choices?.[0]?.delta?.content;
          if (content) yield content;
        } catch {
          throw new DependencyError({
            dependency,
            operation: "stream_completion",
            errorType: "invalid_response",
            message: `${dependency} stream returned invalid JSON data.`,
          });
        }
      }

      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

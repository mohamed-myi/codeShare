import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createOpenAIClient } from "../OpenAIClient.js";

const baseConfig = createTestConfig({ OPENAI_API_KEY: "openai-test-key" });

afterEach(() => {
  vi.restoreAllMocks();
});

function createSseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
}

describe("createOpenAIClient", () => {
  it("throws when OPENAI_API_KEY is missing", () => {
    expect(() => createOpenAIClient(createTestConfig({ OPENAI_API_KEY: undefined }))).toThrow(
      /OPENAI_API_KEY/,
    );
  });
});

describe("OpenAIClient.complete", () => {
  it("returns content from a non-streaming response", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"action":"none","message":""}' } }],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createOpenAIClient(baseConfig);
    const result = await client.complete([{ role: "user", content: "hello" }]);

    expect(result).toBe('{"action":"none","message":""}');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe(baseConfig.OPENAI_MODEL);
    expect(body.stream).toBe(false);
    expect(body.response_format).toBeUndefined();
  });

  it("sends json_schema response_format when a schema is provided", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "{}" } }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createOpenAIClient(baseConfig);
    await client.complete([{ role: "user", content: "score this" }], {
      jsonSchema: {
        name: "scorecard",
        schema: { type: "object", properties: {}, additionalProperties: false },
      },
      temperature: 0.1,
      maxTokens: 900,
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "scorecard",
        strict: true,
        schema: { type: "object", properties: {}, additionalProperties: false },
      },
    });
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(900);
  });

  it("surfaces typed dependency metadata for HTTP failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429 }));

    const client = createOpenAIClient(baseConfig);
    const error = await client
      .complete([{ role: "user", content: "test" }])
      .catch((caught) => caught);

    expect(error).toMatchObject({
      dependency: "openai",
      operation: "complete",
      errorType: "http_error",
      statusCode: 429,
    });
  });

  it("surfaces typed dependency metadata for empty responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [] }) }),
    );

    const client = createOpenAIClient(baseConfig);
    const error = await client
      .complete([{ role: "user", content: "test" }])
      .catch((caught) => caught);

    expect(error).toMatchObject({
      dependency: "openai",
      operation: "complete",
      errorType: "empty_response",
    });
  });

  it("maps timeouts to a typed timeout error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")),
    );

    const client = createOpenAIClient(baseConfig);
    const error = await client
      .complete([{ role: "user", content: "test" }])
      .catch((caught) => caught);

    expect(error).toMatchObject({
      dependency: "openai",
      errorType: "timeout",
      isTimeout: true,
    });
  });
});

describe("OpenAIClient.streamCompletion", () => {
  it("yields content chunks from SSE frames", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        body: createSseBody([
          'data: {"choices":[{"delta":{"content":"Wal"}}]}\n',
          'data: {"choices":[{"delta":{"content":"k me through it."}}]}\n',
          "data: [DONE]\n",
        ]),
      }),
    );

    const client = createOpenAIClient(baseConfig);
    const chunks: string[] = [];
    for await (const chunk of client.streamCompletion([{ role: "user", content: "go" }])) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).toBe("Walk me through it.");
  });
});

describe("OpenAIClient circuit breaker", () => {
  it("opens after consecutive failures and rejects fast", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    const config = createTestConfig({
      OPENAI_API_KEY: "openai-test-key",
      OPENAI_CB_FAILURE_THRESHOLD: 2,
    });
    const client = createOpenAIClient(config);

    await expect(client.complete([{ role: "user", content: "a" }])).rejects.toThrow();
    await expect(client.complete([{ role: "user", content: "b" }])).rejects.toThrow();
    expect(client.getCircuitState()).toBe("open");

    const error = await client.complete([{ role: "user", content: "c" }]).catch((caught) => caught);
    expect(error).toMatchObject({ errorType: "circuit_open" });
  });
});

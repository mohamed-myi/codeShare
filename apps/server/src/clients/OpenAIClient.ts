import type { Config } from "../config.js";
import { readChatCompletionStream } from "../lib/chatCompletionStream.js";
import {
  type CircuitBreaker,
  type CircuitState,
  createCircuitBreaker,
} from "../lib/circuitBreaker.js";
import { DependencyError, isDependencyError } from "../lib/dependencyError.js";

export interface OpenAIMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OpenAIJsonSchema {
  name: string;
  schema: Record<string, unknown>;
}

export interface OpenAICompleteOptions {
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: OpenAIJsonSchema;
}

export interface OpenAIClient {
  complete(messages: OpenAIMessage[], options?: OpenAICompleteOptions): Promise<string>;
  streamCompletion(messages: OpenAIMessage[]): AsyncGenerator<string>;
  getCircuitState(): CircuitState;
}

export interface OpenAIClientOptions {
  onCircuitStateChange?: (from: CircuitState, to: CircuitState) => void;
}

export function createOpenAIClient(config: Config, options?: OpenAIClientOptions): OpenAIClient {
  if (!config.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required to create the OpenAI client.");
  }

  const circuitBreaker: CircuitBreaker = createCircuitBreaker({
    name: "openai",
    failureThreshold: config.OPENAI_CB_FAILURE_THRESHOLD,
    resetTimeoutMs: config.OPENAI_CB_RESET_TIMEOUT_MS,
    onStateChange: options?.onCircuitStateChange,
  });

  function buildRequestBody(
    messages: OpenAIMessage[],
    stream: boolean,
    completeOptions?: OpenAICompleteOptions,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: config.OPENAI_MODEL,
      messages,
      stream,
      max_tokens: completeOptions?.maxTokens ?? config.OPENAI_MAX_TOKENS,
      temperature: completeOptions?.temperature ?? config.OPENAI_TEMPERATURE,
    };

    if (completeOptions?.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: completeOptions.jsonSchema.name,
          strict: true,
          schema: completeOptions.jsonSchema.schema,
        },
      };
    }

    return body;
  }

  function fetchCompletion(body: Record<string, unknown>): Promise<Response> {
    return fetch(config.OPENAI_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(config.OPENAI_REQUEST_TIMEOUT_MS),
      body: JSON.stringify(body),
    });
  }

  return {
    async complete(
      messages: OpenAIMessage[],
      completeOptions?: OpenAICompleteOptions,
    ): Promise<string> {
      return circuitBreaker.execute(async () => {
        try {
          const response = await fetchCompletion(
            buildRequestBody(messages, false, completeOptions),
          );

          if (!response.ok) {
            throw new DependencyError({
              dependency: "openai",
              operation: "complete",
              errorType: "http_error",
              message: `OpenAI API error: ${response.status}`,
              statusCode: response.status,
            });
          }

          const json = (await response.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = json.choices?.[0]?.message?.content;
          if (!content) {
            throw new DependencyError({
              dependency: "openai",
              operation: "complete",
              errorType: "empty_response",
              message: "OpenAI API returned empty response",
            });
          }
          return content;
        } catch (error) {
          throw toOpenAIDependencyError(error, "complete");
        }
      });
    },

    async *streamCompletion(messages: OpenAIMessage[]): AsyncGenerator<string> {
      const generator = await circuitBreaker.execute(async () => {
        let response: Response;
        try {
          response = await fetchCompletion(buildRequestBody(messages, true));
        } catch (error) {
          throw toOpenAIDependencyError(error, "stream_completion");
        }

        if (!response.ok || !response.body) {
          throw new DependencyError({
            dependency: "openai",
            operation: "stream_completion",
            errorType: "http_error",
            message: `OpenAI API error: ${response.status}`,
            statusCode: response.status,
          });
        }

        return readChatCompletionStream(response, "openai");
      });

      yield* generator;
    },

    getCircuitState(): CircuitState {
      return circuitBreaker.getState();
    },
  };
}

function toOpenAIDependencyError(
  error: unknown,
  operation: "complete" | "stream_completion",
): DependencyError {
  if (isDependencyError(error)) {
    return error;
  }

  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new DependencyError({
      dependency: "openai",
      operation,
      errorType: "timeout",
      message: "OpenAI request timed out.",
      isTimeout: true,
      cause: error,
    });
  }

  return new DependencyError({
    dependency: "openai",
    operation,
    errorType: "network_error",
    message: "OpenAI request failed.",
    cause: error,
  });
}

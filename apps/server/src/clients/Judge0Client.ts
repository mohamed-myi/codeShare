import { z } from "zod";
import type { Config } from "../config.js";
import {
  type CircuitBreaker,
  type CircuitState,
  createCircuitBreaker,
} from "../lib/circuitBreaker.js";
import { DependencyError, isDependencyError } from "../lib/dependencyError.js";
import type { RunnerAccessRecorder } from "../lib/runnerAccess.js";

const RAPID_API_HOST = "judge0-ce.p.rapidapi.com";
const judge0ResponseSchema = z.object({
  stdout: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
  stderr: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
  status: z.object({
    id: z.number().int(),
    description: z.string().default(""),
  }),
  time: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
  memory: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
});

type Judge0Response = z.infer<typeof judge0ResponseSchema>;

const PROVIDER_MESSAGE_MAX_CHARS = 200;

interface KeyCheck {
  result: "ok" | "rejected" | "failed";
  statusCode: number;
  providerMessage?: string;
}

export interface Judge0ClientOptions {
  runnerAccess?: RunnerAccessRecorder;
  onCircuitStateChange?: (from: CircuitState, to: CircuitState) => void;
}

/** Names a non-2xx Judge0 answer by its kind. */
export function judge0HttpErrorType(status: number): string {
  if (status === 401 || status === 403) return "auth_rejected";
  if (status === 429) return "rate_limited";
  return "http_error";
}

/**
 * Reads a Judge0 error body for the logs: at most 200 characters, no line breaks, and every copy
 * of the API key replaced with `[redacted]`. Returns undefined when the body can't be read.
 */
export async function readProviderMessage(
  response: Response,
  apiKey: string,
): Promise<string | undefined> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  const redacted = apiKey ? text.split(apiKey).join("[redacted]") : text;
  return redacted.replace(/[\r\n]+/g, " ").slice(0, PROVIDER_MESSAGE_MAX_CHARS);
}

export function createJudge0Client(config: Config, options?: Judge0ClientOptions) {
  const circuitBreaker: CircuitBreaker = createCircuitBreaker({
    name: "judge0",
    failureThreshold: config.JUDGE0_CB_FAILURE_THRESHOLD,
    resetTimeoutMs: config.JUDGE0_CB_RESET_TIMEOUT_MS,
    onStateChange: options?.onCircuitStateChange,
  });

  function recordResponse(response: Response): KeyCheck["result"] {
    if (response.ok) {
      options?.runnerAccess?.record("accepting");
      return "ok";
    }
    if (judge0HttpErrorType(response.status) === "auth_rejected") {
      options?.runnerAccess?.record("rejected");
      return "rejected";
    }
    return "failed";
  }

  return {
    // Probing the key must neither consume a run nor affect the submission breaker.
    async checkAccess(): Promise<KeyCheck> {
      const response = await fetch(`${config.JUDGE0_API_URL}/about`, {
        method: "GET",
        headers: buildHeaders(config),
        signal: AbortSignal.timeout(config.JUDGE0_REQUEST_TIMEOUT_MS),
      });
      const result = recordResponse(response);
      if (response.ok) {
        void response.body?.cancel().catch(() => {});
        return { result, statusCode: response.status };
      }
      return {
        result,
        statusCode: response.status,
        providerMessage: await readProviderMessage(response, config.JUDGE0_API_KEY),
      };
    },

    async submit(sourceCode: string, timeLimitMs: number): Promise<Judge0Response> {
      return circuitBreaker.execute(async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), config.JUDGE0_REQUEST_TIMEOUT_MS);

        try {
          let response: Response;
          try {
            response = await fetch(
              `${config.JUDGE0_API_URL}/submissions?base64_encoded=false&wait=true`,
              {
                method: "POST",
                headers: buildHeaders(config),
                body: JSON.stringify({
                  source_code: sourceCode,
                  language_id: 71, // Python 3
                  cpu_time_limit: timeLimitMs / 1000,
                  memory_limit: 256_000, // 256 MB in KB
                }),
                signal: controller.signal,
              },
            );
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
              throw new DependencyError({
                dependency: "judge0",
                operation: "submit",
                errorType: "timeout",
                message: "Judge0 request timed out.",
                isTimeout: true,
                cause: error,
              });
            }

            throw new DependencyError({
              dependency: "judge0",
              operation: "submit",
              errorType: "network_error",
              message: "Judge0 request failed.",
              cause: error,
            });
          }

          recordResponse(response);
          if (!response.ok) {
            throw new DependencyError({
              dependency: "judge0",
              operation: "submit",
              errorType: judge0HttpErrorType(response.status),
              message: `Judge0 API error: ${response.status}`,
              statusCode: response.status,
              providerMessage: await readProviderMessage(response, config.JUDGE0_API_KEY),
            });
          }

          const parsed = judge0ResponseSchema.safeParse(await response.json());
          if (!parsed.success) {
            throw new DependencyError({
              dependency: "judge0",
              operation: "submit",
              errorType: "invalid_response",
              message: "Judge0 response failed validation.",
            });
          }

          return parsed.data;
        } catch (error) {
          if (isDependencyError(error)) {
            throw error;
          }
          throw new DependencyError({
            dependency: "judge0",
            operation: "submit",
            errorType: "unexpected_error",
            message: "Judge0 request failed.",
            cause: error,
          });
        } finally {
          clearTimeout(timeout);
        }
      });
    },

    getCircuitState(): CircuitState {
      return circuitBreaker.getState();
    },

    /** True when the breaker would refuse a submit now (open, or half open with a trial running). */
    wouldReject(): boolean {
      return circuitBreaker.wouldReject();
    },
  };
}

function buildHeaders(config: Config): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-RapidAPI-Key": config.JUDGE0_API_KEY,
    "X-RapidAPI-Host": RAPID_API_HOST,
  };
}

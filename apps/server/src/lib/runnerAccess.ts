import type { StatusDependency } from "@codeshare/shared";
import type { Logger } from "pino";
import type { createJudge0Client } from "../clients/Judge0Client.js";
import type { CircuitState } from "./circuitBreaker.js";
import type { ReliabilityStore, RunnerAccess } from "./reliabilityStore.js";

export interface RunnerAccessRecorder {
  record(status: RunnerAccess["status"]): void;
}

export function createRunnerAccessRecorder(
  store: ReliabilityStore,
  logger: Pick<Logger, "warn">,
): RunnerAccessRecorder {
  return {
    record(status) {
      // Store progress independently of the submission and its circuit breaker.
      void store.recordRunnerAccess(status).catch((err) => {
        logger.warn({ event: "runner_access_write_failed", err });
      });
    },
  };
}

export async function runnerDependency(
  circuitState: CircuitState,
  store: ReliabilityStore,
  logger: Pick<Logger, "warn">,
): Promise<StatusDependency> {
  const access = await store.getRunnerAccess().catch((err) => {
    logger.warn({ event: "status_runner_access_failed", err });
    return null;
  });
  return {
    name: "judge0",
    circuitState,
    available: circuitState !== "open" && access?.status !== "rejected",
  };
}

export async function runJudge0KeyCheck(
  client: Pick<ReturnType<typeof createJudge0Client>, "checkAccess">,
  logger: Pick<Logger, "info" | "warn" | "error">,
  environment: string,
): Promise<void> {
  if (environment === "development") return;
  const event = "judge0_key_check";
  try {
    const { result, statusCode, providerMessage } = await client.checkAccess();
    const entry = { event, result, status_code: statusCode, provider_message: providerMessage };
    if (result === "rejected") logger.error(entry);
    else if (result === "failed") logger.warn(entry);
    else logger.info(entry);
  } catch {
    logger.warn({ event, result: "failed" });
  }
}

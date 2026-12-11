import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { connectRedisClients, type RedisClients } from "../../redis/clients.js";
import { deadlinesKey } from "../deadlineMember.js";
import {
  RedisDeadlineScheduler,
  type RedisDeadlineSchedulerOptions,
} from "../redisDeadlineScheduler.js";
import {
  CONTRACT_HANDLER_TIMEOUT_MS,
  CONTRACT_MAX_CONCURRENT_HANDLERS,
  type DeadlineSchedulerHarness,
} from "./deadlineSchedulerContract.js";

type Logger = RedisDeadlineSchedulerOptions["logger"];

export function connectTestClients(
  url: string,
  logger: Logger,
  commandTimeoutMs = 1_000,
): Promise<RedisClients> {
  return connectRedisClients({ url, connectTimeoutMs: 1_000, commandTimeoutMs, logger });
}

export interface SchedulerOnClientsOptions {
  clients: RedisClients;
  keyPrefix: string;
  logger: Logger;
  overrides?: Partial<RedisDeadlineSchedulerOptions>;
}

/** Fast polling, short timeouts and short retries, so tests don't wait long. */
export function schedulerOnClients(options: SchedulerOnClientsOptions): RedisDeadlineScheduler {
  return new RedisDeadlineScheduler({
    client: options.clients.command,
    commandTimeoutMs: options.clients.commandTimeoutMs,
    keyPrefix: options.keyPrefix,
    logger: options.logger,
    pollIntervalMs: 20,
    visibilityTimeoutMs: 1_000,
    handlerTimeoutMs: CONTRACT_HANDLER_TIMEOUT_MS,
    retry: { baseDelayMs: 20 },
    ...options.overrides,
  });
}

export async function pendingDeadlines(clients: RedisClients, keyPrefix: string): Promise<number> {
  return clients.command.zCard(deadlinesKey(keyPrefix));
}

export async function deleteKeys(clients: RedisClients, keyPrefix: string): Promise<void> {
  const keys = await clients.command.keys(`${keyPrefix}*`);
  if (keys.length > 0) await clients.command.del(keys);
}

export async function makeRedisContractHarness(
  url: string,
  keyPrefix: string,
): Promise<DeadlineSchedulerHarness> {
  const logs = createCapturingLogger();
  const clients = await connectTestClients(url, logs.logger);
  const scheduler = schedulerOnClients({
    clients,
    keyPrefix,
    logger: logs.logger,
    overrides: { maxConcurrentHandlers: CONTRACT_MAX_CONCURRENT_HANDLERS },
  });
  return {
    scheduler,
    logs,
    pendingCount: () => pendingDeadlines(clients, keyPrefix),
    close: async () => {
      await deleteKeys(clients, keyPrefix);
      await clients.close();
    },
  };
}

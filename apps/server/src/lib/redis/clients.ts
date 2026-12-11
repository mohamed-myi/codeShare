import type { Logger } from "pino";
import { createClient } from "redis";

export type RedisClient = ReturnType<typeof createClient>;
export type RedisClientRole = "command" | "subscriber";

export interface RedisClientOptions {
  url: string;
  connectTimeoutMs: number;
  /** Upper bound for a command waiting to be written, and for close(). Default 1s. */
  commandTimeoutMs?: number;
  logger: Logger;
}

export interface RedisClients {
  /** Commands and PUBLISH. */
  readonly command: RedisClient;
  /** Only runs SUBSCRIBE; a subscribed connection can't run other commands. */
  readonly subscriber: RedisClient;
  close(): Promise<void>;
}

export class RedisConnectError extends Error {
  override readonly name = "RedisConnectError";
}

const DEFAULT_COMMAND_TIMEOUT_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 2_000;
const STARTUP_CONNECT_ATTEMPTS = 3;
const URL_CREDENTIALS = /\/\/[^/@\s]*@/g;

export function reconnectDelayMs(retries: number): number {
  const exponential = Math.min(100 * 2 ** retries, MAX_RECONNECT_DELAY_MS);
  return exponential + Math.floor(Math.random() * 100);
}

/** Error fields safe to log: the message is stripped of URL credentials. */
export function redisErrorLogFields(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) {
    return { error_message: String(error).replace(URL_CREDENTIALS, "//[REDACTED]@") };
  }
  const fields: Record<string, string> = {
    error_name: error.name,
    error_message: error.message.replace(URL_CREDENTIALS, "//[REDACTED]@"),
  };
  if ("code" in error && typeof error.code === "string") fields.error_code = error.code;
  return fields;
}

/** Creates an unconnected client that logs errors instead of crashing on them. */
export function createRedisClient(role: RedisClientRole, options: RedisClientOptions): RedisClient {
  const client = createClient({
    url: options.url,
    // Fail fast while disconnected instead of queueing commands.
    disableOfflineQueue: true,
    commandOptions: { timeout: options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS },
    socket: {
      connectTimeout: options.connectTimeoutMs,
      reconnectStrategy: reconnectDelayMs,
    },
  });
  client.on("error", (error: unknown) => {
    options.logger.warn(
      { event: "redis_client_error", redis_client: role, ...redisErrorLogFields(error) },
      "Redis client error",
    );
  });
  client.on("ready", () => {
    options.logger.info({ event: "redis_client_ready", redis_client: role }, "Redis client ready");
  });
  return client;
}

/**
 * Connects the command and subscriber clients.
 * Rejects with RedisConnectError if both aren't ready within a bounded time.
 */
export async function connectRedisClients(options: RedisClientOptions): Promise<RedisClients> {
  const command = createRedisClient("command", options);
  const subscriber = createRedisClient("subscriber", options);
  const startupTimeoutMs = options.connectTimeoutMs * STARTUP_CONNECT_ATTEMPTS;
  const closeTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

  try {
    await withDeadline(Promise.all([command.connect(), subscriber.connect()]), startupTimeoutMs);
  } catch (error) {
    destroyClient(command);
    destroyClient(subscriber);
    throw new RedisConnectError(
      `Redis was not ready within ${startupTimeoutMs}ms: ${redisErrorLogFields(error).error_message}`,
    );
  }

  return {
    command,
    subscriber,
    close: async () => {
      await Promise.all([
        closeClient(command, closeTimeoutMs),
        closeClient(subscriber, closeTimeoutMs),
      ]);
    },
  };
}

async function closeClient(client: RedisClient, timeoutMs: number): Promise<void> {
  if (!client.isOpen) return;
  try {
    await withDeadline(client.close(), timeoutMs);
  } catch {
    destroyClient(client);
  }
}

function destroyClient(client: RedisClient): void {
  if (client.isOpen) client.destroy();
}

async function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

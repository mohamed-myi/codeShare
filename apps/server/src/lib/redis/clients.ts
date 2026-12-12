import type { Logger } from "pino";
import { createClient } from "redis";
import { withDeadline } from "./deadline.js";

export type RedisClient = ReturnType<typeof createClient>;
export type RedisClientRole = "command" | "subscriber";

export interface RedisClientOptions {
  url: string;
  connectTimeoutMs: number;
  /** Deadline for each call: queue time, reply time (via withDeadline) and close(). Default 1s. */
  commandTimeoutMs?: number;
  /** PING interval on each connection. Default 30s. */
  pingIntervalMs?: number;
  logger: Logger;
}

export interface RedisClients {
  /** Commands and PUBLISH. */
  readonly command: RedisClient;
  /** Only runs SUBSCRIBE; a subscribed connection can't run other commands. */
  readonly subscriber: RedisClient;
  /** Deadline for every call made with these clients; pass it to withDeadline. */
  readonly commandTimeoutMs: number;
  close(): Promise<void>;
}

export class RedisConnectError extends Error {
  override readonly name = "RedisConnectError";
}

const DEFAULT_COMMAND_TIMEOUT_MS = 1_000;
// Node drops keepAlive for TLS sockets, so rediss:// has no TCP keepalive.
// Cloud Run closes idle egress after 10 min (VPC) or 20 min (internet).
const DEFAULT_PING_INTERVAL_MS = 30_000;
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
    // Keeps an idle connection open, and a write finds a dropped one so it reconnects.
    pingInterval: options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS,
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
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

  try {
    await withDeadline(Promise.all([command.connect(), subscriber.connect()]), {
      operation: "connect",
      timeoutMs: startupTimeoutMs,
    });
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
    commandTimeoutMs,
    close: async () => {
      await Promise.all([
        closeClient(command, commandTimeoutMs),
        closeClient(subscriber, commandTimeoutMs),
      ]);
    },
  };
}

async function closeClient(client: RedisClient, timeoutMs: number): Promise<void> {
  if (!client.isOpen) return;
  // close() waits for replies that a disconnected client won't get.
  if (!client.isReady) {
    client.destroy();
    return;
  }
  // close() marks the client closed at once, so destroy() can't run after it.
  await withDeadline(client.close(), { operation: "close", timeoutMs }).catch(() => undefined);
}

function destroyClient(client: RedisClient): void {
  if (client.isOpen) client.destroy();
}

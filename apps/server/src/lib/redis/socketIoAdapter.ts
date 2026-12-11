import { createAdapter } from "@socket.io/redis-adapter";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { type RedisClients, redisErrorLogFields } from "./clients.js";
import { withDeadline } from "./deadline.js";

export interface AttachRedisAdapterOptions {
  clients: RedisClients;
  keyPrefix: string;
  logger: Logger;
}

// The adapter calls these without awaiting them.
const ADAPTER_PUBLISH_METHODS = ["publish"] as const;
const ADAPTER_SUBSCRIBE_METHODS = [
  "subscribe",
  "pSubscribe",
  "unsubscribe",
  "pUnsubscribe",
] as const;

/**
 * Returns a view of `target` whose listed methods resolve to undefined instead of
 * rejecting, and report the rejection to `onRejected`.
 */
export function withCaughtRejections<T extends object>(
  target: T,
  methods: readonly (keyof T & string)[],
  onRejected: (method: string, error: unknown) => void,
): T {
  const caught = new Set<string>(methods);
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      if (typeof property !== "string" || !caught.has(property)) return value.bind(object);
      return (...args: unknown[]) => {
        const result: unknown = value.apply(object, args);
        if (!(result instanceof Promise)) return result;
        return result.catch((error: unknown) => onRejected(property, error));
      };
    },
  });
}

/**
 * Makes `io.to(room).emit` reach sockets on every instance that shares the Redis.
 * Resolves once this instance's adapter subscriptions are active; rejects if Redis is late.
 */
export async function attachRedisAdapter(
  io: Server,
  options: AttachRedisAdapterOptions,
): Promise<void> {
  const onRejected = (method: string, error: unknown) => {
    options.logger.warn(
      { event: "socketio_redis_adapter_command_failed", method, ...redisErrorLogFields(error) },
      "Socket.io Redis adapter command failed",
    );
  };
  const { command, subscriber } = options.clients;
  const pubClient = withCaughtRejections(command, ADAPTER_PUBLISH_METHODS, onRejected);
  const subClient = withCaughtRejections(subscriber, ADAPTER_SUBSCRIBE_METHODS, onRejected);
  const channelKey = `${options.keyPrefix}socket.io`;

  io.adapter(createAdapter(pubClient, subClient, { key: channelKey }));
  await waitForEarlierSubscriptions(options.clients, `${channelKey}-ready`);
}

// Redis answers one connection in order, so this ack follows the adapter's own.
async function waitForEarlierSubscriptions(clients: RedisClients, channel: string): Promise<void> {
  const listener = () => undefined;
  const timeoutMs = clients.commandTimeoutMs;
  try {
    await withDeadline(clients.subscriber.subscribe(channel, listener), {
      operation: "SUBSCRIBE",
      timeoutMs,
    });
  } catch (error) {
    // A late SUBSCRIBE reply would still add the listener.
    clients.subscriber.unsubscribe(channel, listener).catch(() => undefined);
    throw error;
  }
  await withDeadline(clients.subscriber.unsubscribe(channel, listener), {
    operation: "UNSUBSCRIBE",
    timeoutMs,
  });
}

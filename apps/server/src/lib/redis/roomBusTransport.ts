import type { Logger } from "pino";
import type { RoomBusTransport } from "../roomBus.js";
import { type RedisClients, redisErrorLogFields } from "./clients.js";
import { RedisDeadlineError, withDeadline } from "./deadline.js";

type ChannelListener = (message: string) => void;

export interface RedisRoomBusTransportOptions {
  clients: RedisClients;
  logger: Logger;
}

/**
 * One Redis channel per room, on the shared subscriber connection. Every call has a deadline.
 * node-redis keeps a listener whose UNSUBSCRIBE failed and resubscribes it after a reconnect,
 * so failed unsubscribes are kept and sent again each time the subscriber is ready.
 */
export function createRedisRoomBusTransport(
  options: RedisRoomBusTransportOptions,
): RoomBusTransport {
  const { clients, logger } = options;
  const timeoutMs = clients.commandTimeoutMs;
  const pendingUnsubscribes = new Map<ChannelListener, string>();

  const unsubscribe = async (channel: string, listener: ChannelListener): Promise<void> => {
    pendingUnsubscribes.set(listener, channel);
    const attempt = clients.subscriber.unsubscribe(channel, listener);
    // A reply after the deadline still counts.
    attempt.then(
      () => pendingUnsubscribes.delete(listener),
      () => undefined,
    );
    await withDeadline(attempt, { operation: "UNSUBSCRIBE", timeoutMs });
  };

  const retryUnsubscribes = () => {
    for (const [listener, channel] of pendingUnsubscribes) {
      unsubscribe(channel, listener).catch((error: unknown) => {
        logger.warn(
          { event: "room_bus_unsubscribe_retry_failed", ...redisErrorLogFields(error) },
          "Room bus unsubscribe retry failed; it's sent again on the next reconnect",
        );
      });
    }
  };
  clients.subscriber.on("ready", retryUnsubscribes);

  return {
    publish: async (channel, message) => {
      await withDeadline(clients.command.publish(channel, message), {
        operation: "PUBLISH",
        timeoutMs,
      });
    },
    subscribe: async (channel, listener) => {
      try {
        await withDeadline(clients.subscriber.subscribe(channel, listener), {
          operation: "SUBSCRIBE",
          timeoutMs,
        });
      } catch (error) {
        // A late SUBSCRIBE reply would still add the listener.
        if (error instanceof RedisDeadlineError)
          unsubscribe(channel, listener).catch(() => undefined);
        throw error;
      }
    },
    unsubscribe,
    close: () => {
      clients.subscriber.off("ready", retryUnsubscribes);
      pendingUnsubscribes.clear();
    },
  };
}

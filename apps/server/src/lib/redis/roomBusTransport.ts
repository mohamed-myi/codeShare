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
  const subscribesInFlight = new Map<string, Set<Promise<unknown>>>();

  const trackSubscribe = (channel: string, attempt: Promise<unknown>): void => {
    const attempts = subscribesInFlight.get(channel) ?? new Set<Promise<unknown>>();
    attempts.add(attempt);
    subscribesInFlight.set(channel, attempts);
    const settle = () => {
      attempts.delete(attempt);
      if (attempts.size === 0 && subscribesInFlight.get(channel) === attempts) {
        subscribesInFlight.delete(channel);
      }
    };
    attempt.then(settle, settle);
  };

  const settleSubscribes = async (channel: string): Promise<void> => {
    for (let attempts = subscribesInFlight.get(channel); attempts; ) {
      await Promise.allSettled([...attempts]);
      attempts = subscribesInFlight.get(channel);
    }
  };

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

  const retryUnsubscribe = async (channel: string, listener: ChannelListener): Promise<void> => {
    // An UNSUBSCRIBE sent after an unanswered rejoin SUBSCRIBE would drop the live room.
    await settleSubscribes(channel);
    if (pendingUnsubscribes.get(listener) !== channel) return;
    await unsubscribe(channel, listener);
  };

  const retryUnsubscribes = () => {
    for (const [listener, channel] of pendingUnsubscribes) {
      retryUnsubscribe(channel, listener).catch((error: unknown) => {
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
      const attempt = clients.subscriber.subscribe(channel, listener);
      trackSubscribe(channel, attempt);
      try {
        await withDeadline(attempt, { operation: "SUBSCRIBE", timeoutMs });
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
      subscribesInFlight.clear();
    },
  };
}

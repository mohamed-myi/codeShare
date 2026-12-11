import type { Logger } from "pino";
import { type RedisClients, redisErrorLogFields } from "./clients.js";
import { RedisDeadlineError, withDeadline } from "./deadline.js";

/** Must not throw: a throwing listener stops later messages on the shared subscriber. */
export type BinaryListener = (message: Buffer) => void;

export interface BinaryPubSub {
  publish(channel: string, message: Uint8Array): Promise<void>;
  /** Rejects if Redis is down or late; a late reply is undone in the background. */
  subscribe(channel: string, listener: BinaryListener): Promise<void>;
  unsubscribe(channel: string, listener: BinaryListener): Promise<void>;
  /** Number of subscriber connections on the channel, this one included. */
  countSubscribers(channel: string): Promise<number>;
  /** Listeners subscribed, or unsubscribed without a confirmed reply yet. */
  listenerCount(): number;
  close(): void;
}

export interface BinaryPubSubOptions {
  clients: RedisClients;
  logger: Logger;
}

const BUFFER_MODE = true;

/**
 * Pub/sub for binary payloads: messages arrive as Buffers and are never decoded as text.
 * Unsubscribes that fail are sent again each time the subscriber is ready.
 */
export function createBinaryPubSub(options: BinaryPubSubOptions): BinaryPubSub {
  const { clients, logger } = options;
  const timeoutMs = clients.commandTimeoutMs;
  const active = new Map<BinaryListener, string>();
  const pendingUnsubscribes = new Map<BinaryListener, string>();

  const unsubscribe = async (channel: string, listener: BinaryListener): Promise<void> => {
    active.delete(listener);
    pendingUnsubscribes.set(listener, channel);
    const attempt = clients.subscriber.unsubscribe(channel, listener, BUFFER_MODE);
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
          { event: "yjs_unsubscribe_retry_failed", ...redisErrorLogFields(error) },
          "Yjs channel unsubscribe retry failed; it's sent again on the next reconnect",
        );
      });
    }
  };
  clients.subscriber.on("ready", retryUnsubscribes);

  return {
    publish: async (channel, message) => {
      const payload = Buffer.from(message.buffer, message.byteOffset, message.byteLength);
      await withDeadline(clients.command.publish(channel, payload), {
        operation: "PUBLISH",
        timeoutMs,
      });
    },
    subscribe: async (channel, listener) => {
      active.set(listener, channel);
      try {
        await withDeadline(clients.subscriber.subscribe(channel, listener, BUFFER_MODE), {
          operation: "SUBSCRIBE",
          timeoutMs,
        });
      } catch (error) {
        active.delete(listener);
        // A late SUBSCRIBE reply would still add the listener.
        if (error instanceof RedisDeadlineError) unsubscribe(channel, listener).catch(() => {});
        throw error;
      }
    },
    unsubscribe,
    countSubscribers: async (channel) => {
      const counts = await withDeadline(clients.command.pubSubNumSub(channel), {
        operation: "PUBSUB NUMSUB",
        timeoutMs,
      });
      return Number(counts[channel] ?? 0);
    },
    listenerCount: () => active.size + pendingUnsubscribes.size,
    close: () => {
      clients.subscriber.off("ready", retryUnsubscribes);
      pendingUnsubscribes.clear();
      active.clear();
    },
  };
}

import { EventEmitter } from "node:events";
import {
  type CustomTestCase,
  type ExecutionResult,
  executionResultSchema,
  roomCodeSchema,
  testcaseAddSchema,
} from "@codeshare/shared";
import type { Logger } from "pino";
import { z } from "zod";
import { roomCodeLogFields } from "./logger.js";
import { type RedisClients, redisErrorLogFields } from "./redis/clients.js";

/** Server-to-server events about one room. */
export type RoomEvent =
  | { type: "execution_result"; result: ExecutionResult }
  | { type: "custom_test_added"; testCase: CustomTestCase };

export type RoomEventHandler = (event: RoomEvent) => void | Promise<void>;
export type Unsubscribe = () => Promise<void>;

export const roomEventSchema: z.ZodType<RoomEvent> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("execution_result"), result: executionResultSchema }),
  z.object({ type: z.literal("custom_test_added"), testCase: testcaseAddSchema }),
]);

/** Moves raw messages between bus instances; it doesn't parse them. */
export interface RoomBusTransport {
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, listener: (message: string) => void): Promise<void>;
  unsubscribe(channel: string, listener: (message: string) => void): Promise<void>;
}

export type CreateRoomBusOptions =
  | { kind: "memory"; keyPrefix: string; logger: Logger; hub?: EventEmitter }
  | { kind: "redis"; keyPrefix: string; logger: Logger; clients: RedisClients };

interface RoomSubscription {
  readonly handlers: Set<RoomEventHandler>;
  readonly listener: (message: string) => void;
  readonly ready: Promise<void>;
}

type DecodeResult = { ok: true; event: RoomEvent } | { ok: false; reason: string };

export function roomBusChannel(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}room:${roomCode}`;
}

export function createRoomBus(options: CreateRoomBusOptions): RoomBus {
  const transport =
    options.kind === "redis"
      ? createRedisRoomBusTransport(options.clients)
      : createMemoryRoomBusTransport(options.hub ?? new EventEmitter());
  return new RoomBus({ transport, keyPrefix: options.keyPrefix, logger: options.logger });
}

/** In-process transport. Delivery is async, like Redis. */
export function createMemoryRoomBusTransport(hub: EventEmitter): RoomBusTransport {
  hub.setMaxListeners(0);
  return {
    publish: async (channel, message) => {
      queueMicrotask(() => hub.emit(channel, message));
    },
    subscribe: async (channel, listener) => {
      hub.on(channel, listener);
    },
    unsubscribe: async (channel, listener) => {
      hub.off(channel, listener);
    },
  };
}

/** One Redis channel per room, on the shared subscriber connection. */
export function createRedisRoomBusTransport(clients: RedisClients): RoomBusTransport {
  return {
    publish: async (channel, message) => {
      await clients.command.publish(channel, message);
    },
    subscribe: (channel, listener) => clients.subscriber.subscribe(channel, listener),
    unsubscribe: (channel, listener) => clients.subscriber.unsubscribe(channel, listener),
  };
}

/**
 * Typed publish/subscribe for room events across server instances.
 * Every subscriber of a room gets each event, including ones on the publishing instance.
 */
export class RoomBus {
  private readonly rooms = new Map<string, RoomSubscription>();
  private readonly transport: RoomBusTransport;
  private readonly keyPrefix: string;
  private readonly logger: Logger;

  constructor(options: { transport: RoomBusTransport; keyPrefix: string; logger: Logger }) {
    this.transport = options.transport;
    this.keyPrefix = options.keyPrefix;
    this.logger = options.logger;
  }

  /** Never rejects: invalid input and transport failures are logged and dropped. */
  async publish(roomCode: string, event: RoomEvent): Promise<void> {
    const room = roomCodeSchema.safeParse(roomCode);
    const parsed = roomEventSchema.safeParse(event);
    if (!room.success || !parsed.success) {
      this.logger.warn(
        {
          event: "room_bus_publish_rejected",
          reason: room.success ? "invalid_event" : "invalid_room",
        },
        "Room bus event rejected before publish",
      );
      return;
    }
    try {
      await this.transport.publish(this.channel(room.data), JSON.stringify(parsed.data));
    } catch (error) {
      this.logger.warn(
        {
          event: "room_bus_publish_failed",
          ...roomCodeLogFields(room.data),
          room_event_type: parsed.data.type,
          ...redisErrorLogFields(error),
        },
        "Room bus publish failed",
      );
    }
  }

  /** Resolves once events for the room can be received; rejects if the transport fails. */
  async subscribe(roomCode: string, handler: RoomEventHandler): Promise<Unsubscribe> {
    const room = roomCodeSchema.safeParse(roomCode);
    if (!room.success) throw new Error("Invalid room code");
    const code = room.data;
    const subscription = this.rooms.get(code) ?? this.openRoom(code);
    subscription.handlers.add(handler);
    try {
      await subscription.ready;
    } catch (error) {
      await this.removeHandler(code, subscription, handler);
      throw error;
    }

    let isSubscribed = true;
    return async () => {
      if (!isSubscribed) return;
      isSubscribed = false;
      await this.removeHandler(code, subscription, handler);
    };
  }

  async close(): Promise<void> {
    const rooms = [...this.rooms.entries()];
    this.rooms.clear();
    await Promise.all(rooms.map(([code, subscription]) => this.closeRoom(code, subscription)));
  }

  private openRoom(code: string): RoomSubscription {
    const handlers = new Set<RoomEventHandler>();
    const listener = (message: string) => this.deliver(code, handlers, message);
    const ready = this.transport.subscribe(this.channel(code), listener);
    // Each subscribe() awaits `ready`; this only stops an early rejection being reported twice.
    ready.catch(() => undefined);
    const subscription = { handlers, listener, ready };
    this.rooms.set(code, subscription);
    return subscription;
  }

  private async removeHandler(
    code: string,
    subscription: RoomSubscription,
    handler: RoomEventHandler,
  ): Promise<void> {
    subscription.handlers.delete(handler);
    if (subscription.handlers.size > 0 || this.rooms.get(code) !== subscription) return;
    this.rooms.delete(code);
    await this.closeRoom(code, subscription);
  }

  private async closeRoom(code: string, subscription: RoomSubscription): Promise<void> {
    subscription.handlers.clear();
    const isSubscribed = await subscription.ready.then(
      () => true,
      () => false,
    );
    if (!isSubscribed) return;
    try {
      await this.transport.unsubscribe(this.channel(code), subscription.listener);
    } catch (error) {
      this.logger.warn(
        {
          event: "room_bus_unsubscribe_failed",
          ...roomCodeLogFields(code),
          ...redisErrorLogFields(error),
        },
        "Room bus unsubscribe failed",
      );
    }
  }

  private deliver(code: string, handlers: ReadonlySet<RoomEventHandler>, message: string): void {
    const decoded = decodeRoomEvent(message);
    if (!decoded.ok) {
      this.logger.warn(
        {
          event: "room_bus_message_dropped",
          ...roomCodeLogFields(code),
          reason: decoded.reason,
          message_bytes: Buffer.byteLength(String(message)),
        },
        "Room bus message dropped",
      );
      return;
    }
    for (const handler of [...handlers]) this.runHandler(code, handler, decoded.event);
  }

  private runHandler(code: string, handler: RoomEventHandler, event: RoomEvent): void {
    const onError = (error: unknown) => {
      this.logger.error(
        {
          event: "room_bus_handler_failed",
          ...roomCodeLogFields(code),
          room_event_type: event.type,
          err: error,
        },
        "Room bus handler failed",
      );
    };
    try {
      const result = handler(event);
      if (result instanceof Promise) result.catch(onError);
    } catch (error) {
      onError(error);
    }
  }

  private channel(code: string): string {
    return roomBusChannel(this.keyPrefix, code);
  }
}

function decodeRoomEvent(message: string): DecodeResult {
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const parsed = roomEventSchema.safeParse(value);
  return parsed.success ? { ok: true, event: parsed.data } : { ok: false, reason: "invalid_event" };
}

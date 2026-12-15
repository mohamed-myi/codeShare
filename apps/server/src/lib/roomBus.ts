import { EventEmitter } from "node:events";
import {
  type CustomTestCase,
  displayNameSchema,
  type ExecutionResult,
  executionResultSchema,
  interviewerUserMessageSchema,
  roomCodeSchema,
  testcaseAddSchema,
} from "@codeshare/shared";
import type { Logger } from "pino";
import { z } from "zod";
import { instanceIdSchema } from "../models/connectionOwner.js";
import { roomCodeLogFields } from "./logger.js";
import { type RedisClients, redisErrorLogFields } from "./redis/clients.js";
import { createRedisRoomBusTransport } from "./redis/roomBusTransport.js";

const DEFAULT_USER_AUTHOR_NAME = "Guest";

/** Server-to-server events about one room. */
export type RoomEvent =
  | { type: "execution_result"; result: ExecutionResult }
  | { type: "custom_test_added"; testCase: CustomTestCase }
  | { type: "interviewer_start" }
  | { type: "interviewer_stop" }
  | { type: "interviewer_end" }
  // The runner let go of the lease on shutdown, so another instance can take it now.
  | { type: "interviewer_handover" }
  | { type: "interviewer_user_message"; text: string; authorName: string; socketId?: string };

/** Server-wide notices about rooms, on one channel every instance listens to. */
export type RoomNotice = { type: "room_destroyed"; roomCode: string; from: string };

export type RoomEventHandler = (event: RoomEvent) => void | Promise<void>;
export type RoomNoticeHandler = (notice: RoomNotice) => void | Promise<void>;
export type Unsubscribe = () => Promise<void>;

export const roomEventSchema: z.ZodType<RoomEvent> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("execution_result"), result: executionResultSchema }),
  z.object({ type: z.literal("custom_test_added"), testCase: testcaseAddSchema }),
  z.object({ type: z.literal("interviewer_start") }),
  z.object({ type: z.literal("interviewer_stop") }),
  z.object({ type: z.literal("interviewer_end") }),
  z.object({ type: z.literal("interviewer_handover") }),
  z.object({
    type: z.literal("interviewer_user_message"),
    text: interviewerUserMessageSchema.shape.text,
    // Set by the handler from the sender's seat. The default covers an older sender.
    authorName: displayNameSchema.default(DEFAULT_USER_AUTHOR_NAME),
    socketId: z.string().min(1).optional(),
  }),
]);

export const roomNoticeSchema: z.ZodType<RoomNotice> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("room_destroyed"),
    roomCode: roomCodeSchema,
    // Instance that destroyed the room.
    from: instanceIdSchema,
  }),
]);

/** Moves raw messages between bus instances; it doesn't parse them. */
export interface RoomBusTransport {
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, listener: (message: string) => void): Promise<void>;
  unsubscribe(channel: string, listener: (message: string) => void): Promise<void>;
  /** Stops background work; the bus has already closed its rooms. */
  close(): void;
}

export type CreateRoomBusOptions =
  | { kind: "memory"; keyPrefix: string; logger: Logger; hub?: EventEmitter }
  | { kind: "redis"; keyPrefix: string; logger: Logger; clients: RedisClients };

type Handler = (event: unknown) => void | Promise<void>;

interface ChannelSubscription {
  readonly spec: ChannelSpec;
  readonly handlers: Set<Handler>;
  readonly listener: (message: string) => void;
  readonly ready: Promise<void>;
}

/** One channel and how to read and log its messages. */
interface ChannelSpec {
  readonly channel: string;
  readonly schema: z.ZodType<unknown>;
  readonly logFields: Record<string, string>;
}

type DecodeResult = { ok: true; event: unknown } | { ok: false; reason: string };

export function roomBusChannel(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}room:${roomCode}`;
}

export function roomNoticeChannel(keyPrefix: string): string {
  return `${keyPrefix}room-notices`;
}

export function createRoomBus(options: CreateRoomBusOptions): RoomBus {
  const transport =
    options.kind === "redis"
      ? createRedisRoomBusTransport({ clients: options.clients, logger: options.logger })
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
    close: () => undefined,
  };
}

/**
 * Typed publish/subscribe for room events across server instances.
 * Every subscriber of a channel gets each message, including ones on the publishing instance.
 */
export class RoomBus {
  private readonly channels = new Map<string, ChannelSubscription>();
  private readonly transport: RoomBusTransport;
  private readonly keyPrefix: string;
  private readonly logger: Logger;

  constructor(options: { transport: RoomBusTransport; keyPrefix: string; logger: Logger }) {
    this.transport = options.transport;
    this.keyPrefix = options.keyPrefix;
    this.logger = options.logger;
  }

  /**
   * Resolves true once the event is sent, so a caller can tell users when it wasn't.
   * Never rejects: invalid input and transport failures are logged and resolve false.
   */
  async publish(roomCode: string, event: RoomEvent): Promise<boolean> {
    const room = roomCodeSchema.safeParse(roomCode);
    if (!room.success) return this.rejectPublish("invalid_room");
    return this.send(this.roomSpec(room.data), event);
  }

  /** Resolves once events for the room can be received; rejects if the transport fails or is late. */
  async subscribe(roomCode: string, handler: RoomEventHandler): Promise<Unsubscribe> {
    const room = roomCodeSchema.safeParse(roomCode);
    if (!room.success) throw new Error("Invalid room code");
    // The room channel only delivers events that passed roomEventSchema.
    return this.addHandler(this.roomSpec(room.data), handler as Handler);
  }

  /** Sends a notice to every instance. Never rejects; like publish, it resolves false on failure. */
  async publishNotice(notice: RoomNotice): Promise<boolean> {
    return this.send(this.noticeSpec(), notice);
  }

  /** Resolves once notices can be received; rejects if the transport fails or is late. */
  async subscribeNotices(handler: RoomNoticeHandler): Promise<Unsubscribe> {
    // The notice channel only delivers notices that passed roomNoticeSchema.
    return this.addHandler(this.noticeSpec(), handler as Handler);
  }

  async close(): Promise<void> {
    const channels = [...this.channels.entries()];
    this.channels.clear();
    await Promise.all(channels.map(([channel, sub]) => this.closeChannel(channel, sub)));
    this.transport.close();
  }

  private async send(spec: ChannelSpec, event: unknown): Promise<boolean> {
    const parsed = spec.schema.safeParse(event);
    if (!parsed.success) return this.rejectPublish("invalid_event");
    try {
      await this.transport.publish(spec.channel, JSON.stringify(parsed.data));
      return true;
    } catch (error) {
      this.logger.warn(
        {
          event: "room_bus_publish_failed",
          ...spec.logFields,
          room_event_type: typeOf(parsed.data),
          ...redisErrorLogFields(error),
        },
        "Room bus publish failed",
      );
      return false;
    }
  }

  private rejectPublish(reason: "invalid_room" | "invalid_event"): boolean {
    this.logger.warn(
      { event: "room_bus_publish_rejected", reason },
      "Room bus event rejected before publish",
    );
    return false;
  }

  private async addHandler(spec: ChannelSpec, handler: Handler): Promise<Unsubscribe> {
    const subscription = this.channels.get(spec.channel) ?? this.openChannel(spec);
    subscription.handlers.add(handler);
    try {
      await subscription.ready;
    } catch (error) {
      await this.removeHandler(spec.channel, subscription, handler);
      throw error;
    }

    let isSubscribed = true;
    return async () => {
      if (!isSubscribed) return;
      isSubscribed = false;
      await this.removeHandler(spec.channel, subscription, handler);
    };
  }

  private openChannel(spec: ChannelSpec): ChannelSubscription {
    const handlers = new Set<Handler>();
    const listener = (message: string) => this.deliver(spec, handlers, message);
    const ready = this.transport.subscribe(spec.channel, listener);
    // Each subscriber awaits `ready`; this only stops an early rejection being reported twice.
    ready.catch(() => undefined);
    const subscription = { spec, handlers, listener, ready };
    this.channels.set(spec.channel, subscription);
    return subscription;
  }

  private async removeHandler(
    channel: string,
    subscription: ChannelSubscription,
    handler: Handler,
  ): Promise<void> {
    subscription.handlers.delete(handler);
    if (subscription.handlers.size > 0 || this.channels.get(channel) !== subscription) return;
    this.channels.delete(channel);
    await this.closeChannel(channel, subscription);
  }

  private async closeChannel(channel: string, subscription: ChannelSubscription): Promise<void> {
    subscription.handlers.clear();
    const isSubscribed = await subscription.ready.then(
      () => true,
      () => false,
    );
    if (!isSubscribed) return;
    try {
      await this.transport.unsubscribe(channel, subscription.listener);
    } catch (error) {
      this.logger.warn(
        {
          event: "room_bus_unsubscribe_failed",
          ...subscription.spec.logFields,
          ...redisErrorLogFields(error),
        },
        "Room bus unsubscribe failed",
      );
    }
  }

  private deliver(spec: ChannelSpec, handlers: ReadonlySet<Handler>, message: string): void {
    const decoded = decodeMessage(spec.schema, message);
    if (!decoded.ok) {
      this.logger.warn(
        {
          event: "room_bus_message_dropped",
          ...spec.logFields,
          reason: decoded.reason,
          message_bytes: Buffer.byteLength(String(message)),
        },
        "Room bus message dropped",
      );
      return;
    }
    for (const handler of [...handlers]) this.runHandler(spec, handler, decoded.event);
  }

  private runHandler(spec: ChannelSpec, handler: Handler, event: unknown): void {
    const onError = (error: unknown) => {
      this.logger.error(
        {
          event: "room_bus_handler_failed",
          ...spec.logFields,
          room_event_type: typeOf(event),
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

  private roomSpec(code: string): ChannelSpec {
    return {
      channel: roomBusChannel(this.keyPrefix, code),
      schema: roomEventSchema,
      logFields: roomCodeLogFields(code),
    };
  }

  private noticeSpec(): ChannelSpec {
    return { channel: roomNoticeChannel(this.keyPrefix), schema: roomNoticeSchema, logFields: {} };
  }
}

function decodeMessage(schema: z.ZodType<unknown>, message: string): DecodeResult {
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, event: parsed.data } : { ok: false, reason: "invalid_event" };
}

function typeOf(event: unknown): string | undefined {
  return typeof event === "object" && event !== null && "type" in event
    ? String(event.type)
    : undefined;
}

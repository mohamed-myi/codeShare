import { EventEmitter } from "node:events";
import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import {
  customTestEvent,
  executionEvent,
  interviewerEvents,
  OTHER_ROOM,
  ROOM,
  recorder,
} from "../../__tests__/helpers/roomBusFixtures.js";
import { connectRedisClients, type RedisClients } from "../redis/clients.js";
import {
  createRoomBus,
  type RoomBus,
  type RoomEvent,
  type RoomNotice,
  roomBusChannel,
  roomNoticeChannel,
} from "../roomBus.js";

interface BusHarness {
  createBus(): Promise<RoomBus>;
  /** Sends a raw string on the room's channel, bypassing publish validation. */
  injectRaw(roomCode: string, raw: string): Promise<void>;
  /** Transport-level subscriptions for the room (Redis: PUBSUB NUMSUB). */
  subscriptionCount(roomCode: string): Promise<number>;
  /** Sends a raw string on the notice channel. */
  injectRawNotice(raw: string): Promise<void>;
  noticeSubscriptionCount(): Promise<number>;
  cleanup(): Promise<void>;
}

function defineRoomBusContract(makeHarness: (logger: Logger) => Promise<BusHarness>): void {
  let harness: BusHarness;
  let logs: CapturedLogs;

  beforeEach(async () => {
    logs = createCapturingLogger();
    harness = await makeHarness(logs.logger);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("delivers each event type to a subscriber of the room", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);

    const first = received.next();
    await expect(bus.publish(ROOM, executionEvent)).resolves.toBe(true);
    await expect(first).resolves.toEqual(executionEvent);

    const second = received.next();
    await expect(bus.publish(ROOM, customTestEvent)).resolves.toBe(true);
    await expect(second).resolves.toEqual(customTestEvent);
  });

  it("delivers the interviewer events and rejects a blank interviewer message", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);
    const blank = { type: "interviewer_user_message", text: "  " } as unknown as RoomEvent;

    for (const event of interviewerEvents) {
      const next = received.next();
      await expect(bus.publish(ROOM, event)).resolves.toBe(true);
      await expect(next).resolves.toEqual(event);
    }
    await expect(bus.publish(ROOM, blank)).resolves.toBe(false);
  });

  it("gives an interviewer message from an older sender with no author a default author", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);
    const old = { type: "interviewer_user_message", text: "Hash map." } as unknown as RoomEvent;

    const next = received.next();
    await expect(bus.publish(ROOM, old)).resolves.toBe(true);

    await expect(next).resolves.toMatchObject({
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: expect.stringMatching(/\S/),
    });
  });

  it("stops delivering to a handler after it unsubscribes", async () => {
    const bus = await harness.createBus();
    const leaving = recorder();
    const staying = recorder();
    const unsubscribe = await bus.subscribe(ROOM, leaving.handler);
    await bus.subscribe(ROOM, staying.handler);

    await unsubscribe();
    const delivered = staying.next();
    await bus.publish(ROOM, executionEvent);

    await expect(delivered).resolves.toEqual(executionEvent);
    expect(leaving.events).toEqual([]);
  });

  it("removes the transport subscription when the last handler for a room leaves", async () => {
    const bus = await harness.createBus();
    const unsubscribeFirst = await bus.subscribe(ROOM, recorder().handler);
    const unsubscribeSecond = await bus.subscribe(ROOM, recorder().handler);
    expect(await harness.subscriptionCount(ROOM)).toBe(1);

    await unsubscribeFirst();
    expect(await harness.subscriptionCount(ROOM)).toBe(1);

    await unsubscribeSecond();
    await unsubscribeSecond();
    expect(await harness.subscriptionCount(ROOM)).toBe(0);
  });

  it("keeps rooms isolated", async () => {
    const bus = await harness.createBus();
    const roomA = recorder();
    const roomB = recorder();
    await bus.subscribe(ROOM, roomA.handler);
    await bus.subscribe(OTHER_ROOM, roomB.handler);

    const delivered = roomB.next();
    await bus.publish(OTHER_ROOM, customTestEvent);

    await expect(delivered).resolves.toEqual(customTestEvent);
    expect(roomA.events).toEqual([]);
  });

  it("drops and logs malformed messages", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);

    await harness.injectRaw(ROOM, "not json");
    await harness.injectRaw(ROOM, JSON.stringify({ type: "execution_result", result: {} }));
    const valid = received.next();
    await bus.publish(ROOM, customTestEvent);

    await expect(valid).resolves.toEqual(customTestEvent);
    expect(received.events).toEqual([customTestEvent]);
    expect(logs.byEvent("room_bus_message_dropped")).toEqual([
      expect.objectContaining({ level: 40, reason: "invalid_json" }),
      expect.objectContaining({ level: 40, reason: "invalid_event" }),
    ]);
  });

  it("exchanges events between two bus instances", async () => {
    const subscriberBus = await harness.createBus();
    const publisherBus = await harness.createBus();
    const received = recorder();
    await subscriberBus.subscribe(ROOM, received.handler);

    const delivered = received.next();
    await publisherBus.publish(ROOM, executionEvent);

    await expect(delivered).resolves.toEqual(executionEvent);
  });

  it("keeps delivering to other handlers when one throws", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, () => {
      throw new Error("handler failed");
    });
    await bus.subscribe(ROOM, received.handler);

    const delivered = received.next();
    await bus.publish(ROOM, executionEvent);

    await expect(delivered).resolves.toEqual(executionEvent);
    expect(logs.byEvent("room_bus_handler_failed")).toHaveLength(1);
  });

  it("rejects an invalid room code", async () => {
    const bus = await harness.createBus();

    await expect(bus.subscribe("not a room", recorder().handler)).rejects.toThrow(
      "Invalid room code",
    );
    await expect(bus.publish("not a room", executionEvent)).resolves.toBe(false);
    expect(logs.byEvent("room_bus_publish_rejected")).toEqual([
      expect.objectContaining({ reason: "invalid_room" }),
    ]);
  });

  it("doesn't send an invalid event", async () => {
    const bus = await harness.createBus();
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);
    const invalid = { type: "execution_result", result: {} } as unknown as RoomEvent;

    await expect(bus.publish(ROOM, invalid)).resolves.toBe(false);
    const valid = received.next();
    await bus.publish(ROOM, customTestEvent);

    await expect(valid).resolves.toEqual(customTestEvent);
    expect(received.events).toEqual([customTestEvent]);
    expect(logs.byEvent("room_bus_publish_rejected")).toEqual([
      expect.objectContaining({ reason: "invalid_event" }),
    ]);
  });

  it("delivers a notice to every bus, the publisher's included", async () => {
    const publisher = await harness.createBus();
    const other = await harness.createBus();
    const own = noticeRecorder();
    const remote = noticeRecorder();
    await publisher.subscribeNotices(own.handler);
    await other.subscribeNotices(remote.handler);

    const arrived = Promise.all([own.next(), remote.next()]);
    await expect(publisher.publishNotice(destroyedNotice)).resolves.toBe(true);

    await expect(arrived).resolves.toEqual([destroyedNotice, destroyedNotice]);
  });

  it("drops a malformed notice and refuses to send one", async () => {
    const bus = await harness.createBus();
    const received = noticeRecorder();
    await bus.subscribeNotices(received.handler);
    const invalid = { ...destroyedNotice, roomCode: "not a room" };

    await expect(bus.publishNotice(invalid)).resolves.toBe(false);
    await harness.injectRawNotice(JSON.stringify(invalid));
    const valid = received.next();
    await bus.publishNotice(destroyedNotice);

    await expect(valid).resolves.toEqual(destroyedNotice);
    expect(received.notices).toEqual([destroyedNotice]);
    expect(logs.byEvent("room_bus_message_dropped")).toEqual([
      expect.objectContaining({ reason: "invalid_event" }),
    ]);
  });

  it("removes the notice subscription when its last handler leaves", async () => {
    const bus = await harness.createBus();
    const unsubscribe = await bus.subscribeNotices(noticeRecorder().handler);
    expect(await harness.noticeSubscriptionCount()).toBe(1);

    await unsubscribe();

    expect(await harness.noticeSubscriptionCount()).toBe(0);
  });
}

const destroyedNotice: RoomNotice = {
  type: "room_destroyed",
  roomCode: ROOM,
  from: "11111111-1111-4111-8111-111111111111",
};

function noticeRecorder() {
  const notices: RoomNotice[] = [];
  let waiter: ((notice: RoomNotice) => void) | undefined;
  return {
    notices,
    handler: (notice: RoomNotice) => {
      notices.push(notice);
      waiter?.(notice);
      waiter = undefined;
    },
    next: () =>
      new Promise<RoomNotice>((resolve) => {
        waiter = resolve;
      }),
  };
}

describe("memory RoomBus", () => {
  defineRoomBusContract(async (logger) => {
    const hub = new EventEmitter();
    const keyPrefix = "codeshare:";
    const buses: RoomBus[] = [];
    return {
      createBus: async () => {
        const bus = createRoomBus({ kind: "memory", hub, keyPrefix, logger });
        buses.push(bus);
        return bus;
      },
      injectRaw: async (roomCode, raw) => {
        hub.emit(roomBusChannel(keyPrefix, roomCode), raw);
      },
      subscriptionCount: async (roomCode) => hub.listenerCount(roomBusChannel(keyPrefix, roomCode)),
      injectRawNotice: async (raw) => {
        hub.emit(roomNoticeChannel(keyPrefix), raw);
      },
      noticeSubscriptionCount: async () => hub.listenerCount(roomNoticeChannel(keyPrefix)),
      cleanup: async () => {
        for (const bus of buses) await bus.close();
      },
    };
  });
});

describeWithRedis("Redis RoomBus", (redis) => {
  async function connect(url: string, logger: Logger): Promise<RedisClients> {
    return connectRedisClients({ url, connectTimeoutMs: 1_000, commandTimeoutMs: 1_000, logger });
  }

  defineRoomBusContract(async (logger) => {
    const keyPrefix = redis.uniqueKeyPrefix();
    const inspector = await connect(redis.url, logger);
    const buses: RoomBus[] = [];
    const clients: RedisClients[] = [inspector];
    return {
      createBus: async () => {
        const busClients = await connect(redis.url, logger);
        clients.push(busClients);
        const bus = createRoomBus({ kind: "redis", clients: busClients, keyPrefix, logger });
        buses.push(bus);
        return bus;
      },
      injectRaw: async (roomCode, raw) => {
        await inspector.command.publish(roomBusChannel(keyPrefix, roomCode), raw);
      },
      subscriptionCount: async (roomCode) => {
        const channel = roomBusChannel(keyPrefix, roomCode);
        const counts = await inspector.command.pubSubNumSub(channel);
        return counts[channel] ?? 0;
      },
      injectRawNotice: async (raw) => {
        await inspector.command.publish(roomNoticeChannel(keyPrefix), raw);
      },
      noticeSubscriptionCount: async () => {
        const channel = roomNoticeChannel(keyPrefix);
        const counts = await inspector.command.pubSubNumSub(channel);
        return counts[channel] ?? 0;
      },
      cleanup: async () => {
        for (const bus of buses) await bus.close();
        for (const client of clients) await client.close();
      },
    };
  });
});

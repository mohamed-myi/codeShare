import { EventEmitter } from "node:events";
import type { ExecutionResult } from "@codeshare/shared";
import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import { connectRedisClients, type RedisClients } from "../redis/clients.js";
import { createRoomBus, type RoomBus, type RoomEvent, roomBusChannel } from "../roomBus.js";

const ROOM = "abc-xyz";
const OTHER_ROOM = "def-uvw";

const runResult: ExecutionResult = {
  type: "run",
  passed: 1,
  total: 1,
  cases: [{ index: 0, passed: true, elapsedMs: 2 }],
  userStdout: "",
};
const executionEvent: RoomEvent = { type: "execution_result", result: runResult };
const customTestEvent: RoomEvent = {
  type: "custom_test_added",
  testCase: { input: { nums: [1, 2] }, expectedOutput: 3 },
};

interface BusHarness {
  createBus(): Promise<RoomBus>;
  /** Sends a raw string on the room's channel, bypassing publish validation. */
  injectRaw(roomCode: string, raw: string): Promise<void>;
  /** Transport-level subscriptions for the room (Redis: PUBSUB NUMSUB). */
  subscriptionCount(roomCode: string): Promise<number>;
  cleanup(): Promise<void>;
}

function recorder() {
  const events: RoomEvent[] = [];
  let waiter: ((event: RoomEvent) => void) | undefined;
  return {
    events,
    handler: (event: RoomEvent) => {
      events.push(event);
      waiter?.(event);
      waiter = undefined;
    },
    /** Register before publishing. */
    next: () =>
      new Promise<RoomEvent>((resolve) => {
        waiter = resolve;
      }),
  };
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
    await bus.publish(ROOM, executionEvent);
    await expect(first).resolves.toEqual(executionEvent);

    const second = received.next();
    await bus.publish(ROOM, customTestEvent);
    await expect(second).resolves.toEqual(customTestEvent);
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
    await bus.publish("not a room", executionEvent);
    expect(logs.byEvent("room_bus_publish_rejected")).toHaveLength(1);
  });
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
      cleanup: async () => {
        for (const bus of buses) await bus.close();
        for (const client of clients) await client.close();
      },
    };
  });

  it("logs instead of rejecting when Redis is down", async () => {
    const logs = createCapturingLogger();
    const unhandled = trackProcessFailures();
    const proxy = await startRedisProxy(redis.url);
    const clients = await connect(proxy.url, logs.logger);
    const bus = createRoomBus({
      kind: "redis",
      clients,
      keyPrefix: redis.uniqueKeyPrefix(),
      logger: logs.logger,
    });
    try {
      const lostConnection = new Promise<void>((resolve) => {
        clients.command.once("error", () => resolve());
      });
      await proxy.stop();
      await lostConnection;

      await expect(bus.publish(ROOM, executionEvent)).resolves.toBeUndefined();
      await expect(bus.subscribe(ROOM, recorder().handler)).rejects.toThrow();
      await unhandled.settle();

      expect(unhandled.failures).toEqual([]);
      expect(logs.byEvent("room_bus_publish_failed")).toHaveLength(1);
    } finally {
      await bus.close();
      await clients.close();
      unhandled.dispose();
    }
  });
});

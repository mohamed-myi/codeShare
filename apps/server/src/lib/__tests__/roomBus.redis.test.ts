import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  nextEvent,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import {
  customTestEvent,
  executionEvent,
  ROOM,
  recorder,
} from "../../__tests__/helpers/roomBusFixtures.js";
import { connectRedisClients, type RedisClients } from "../redis/clients.js";
import { RedisDeadlineError } from "../redis/deadline.js";
import { createRoomBus, type RoomBus, roomBusChannel } from "../roomBus.js";

describeWithRedis("Redis RoomBus when Redis fails", (redis) => {
  const DEADLINE_MS = 300;
  let proxy: RedisProxy;
  let clients: RedisClients;
  let inspector: RedisClients;
  let bus: RoomBus;
  let keyPrefix: string;
  let logs: CapturedLogs;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    logs = createCapturingLogger();
    unhandled = trackProcessFailures();
    keyPrefix = redis.uniqueKeyPrefix();
    proxy = await startRedisProxy(redis.url);
    clients = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 1_000,
      commandTimeoutMs: DEADLINE_MS,
      logger: logs.logger,
    });
    inspector = await connectRedisClients({
      url: redis.url,
      connectTimeoutMs: 1_000,
      commandTimeoutMs: 1_000,
      logger: logs.logger,
    });
    bus = createRoomBus({ kind: "redis", clients, keyPrefix, logger: logs.logger });
  });

  afterEach(async () => {
    proxy.resume();
    await bus.close();
    await clients.close();
    await inspector.close();
    await proxy.stop();
    unhandled.dispose();
  });

  async function subscriberCount(roomCode: string): Promise<number> {
    const channel = roomBusChannel(keyPrefix, roomCode);
    return (await inspector.command.pubSubNumSub(channel))[channel] ?? 0;
  }

  /** Resolves once Redis has handled every earlier command on the subscriber connection. */
  async function subscriberRoundTrip(): Promise<void> {
    const barrier = `${keyPrefix}barrier`;
    const listener = () => undefined;
    await clients.subscriber.subscribe(barrier, listener);
    await clients.subscriber.unsubscribe(barrier, listener);
  }

  async function cutConnection(): Promise<void> {
    const lost = Promise.all([
      nextEvent(clients.command, "error"),
      nextEvent(clients.subscriber, "error"),
    ]);
    await proxy.stop();
    await lost;
  }

  async function restoreConnection(): Promise<void> {
    const ready = Promise.all([
      nextEvent(clients.command, "ready"),
      nextEvent(clients.subscriber, "ready"),
    ]);
    await proxy.restore();
    await ready;
  }

  async function expectNoUnhandledFailures(): Promise<void> {
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  }

  it("resolves publish false and rejects subscribe while Redis is down", async () => {
    await cutConnection();

    await expect(bus.publish(ROOM, executionEvent)).resolves.toBe(false);
    await expect(bus.subscribe(ROOM, recorder().handler)).rejects.toThrow();

    expect(logs.byEvent("room_bus_publish_failed")).toHaveLength(1);
    await expectNoUnhandledFailures();
  });

  it("resolves publish false at the deadline when Redis stops answering", async () => {
    proxy.pause();
    const started = Date.now();

    await expect(bus.publish(ROOM, executionEvent)).resolves.toBe(false);

    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);
    expect(logs.byEvent("room_bus_publish_failed")).toEqual([
      expect.objectContaining({ error_name: "RedisDeadlineError" }),
    ]);
    await expectNoUnhandledFailures();
  });

  it("rejects subscribe at the deadline and leaves no channel behind", async () => {
    proxy.pause();
    const started = Date.now();

    await expect(bus.subscribe(ROOM, recorder().handler)).rejects.toBeInstanceOf(
      RedisDeadlineError,
    );
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);

    proxy.resume();
    await subscriberRoundTrip();
    expect(await subscriberCount(ROOM)).toBe(0);
    await expectNoUnhandledFailures();
  });

  it("removes the channel after Redis comes back when unsubscribe failed during an outage", async () => {
    const unsubscribe = await bus.subscribe(ROOM, recorder().handler);
    await cutConnection();

    await unsubscribe();
    expect(logs.byEvent("room_bus_unsubscribe_failed")).toHaveLength(1);
    await restoreConnection();
    await subscriberRoundTrip();

    expect(await subscriberCount(ROOM)).toBe(0);
    await expectNoUnhandledFailures();
  });

  it("keeps a room subscribed when a user rejoins it as the unsubscribe retry runs", async () => {
    const unsubscribe = await bus.subscribe(ROOM, recorder().handler);
    proxy.pause();
    await unsubscribe();
    // Dropping the connection rejects the unanswered UNSUBSCRIBE, so it's retried on ready.
    await cutConnection();
    proxy.resume();
    const received = recorder();
    let rejoin: Promise<unknown> = Promise.resolve();
    // Runs before the retry, so the rejoin's SUBSCRIBE is queued first and still unanswered.
    clients.subscriber.prependOnceListener("ready", () => {
      rejoin = bus.subscribe(ROOM, received.handler);
    });

    await restoreConnection();
    await rejoin;
    await subscriberRoundTrip();

    expect(await subscriberCount(ROOM)).toBe(1);
    const delivered = received.next();
    await expect(bus.publish(ROOM, executionEvent)).resolves.toBe(true);
    await expect(delivered).resolves.toEqual(executionEvent);
    await expectNoUnhandledFailures();
  });

  it("delivers events again after a reconnect", async () => {
    const publisher = createRoomBus({
      kind: "redis",
      clients: inspector,
      keyPrefix,
      logger: logs.logger,
    });
    const received = recorder();
    await bus.subscribe(ROOM, received.handler);
    await cutConnection();
    await restoreConnection();

    const fromOtherInstance = received.next();
    await expect(publisher.publish(ROOM, executionEvent)).resolves.toBe(true);
    await expect(fromOtherInstance).resolves.toEqual(executionEvent);
    const fromSameInstance = received.next();
    await expect(bus.publish(ROOM, customTestEvent)).resolves.toBe(true);
    await expect(fromSameInstance).resolves.toEqual(customTestEvent);
    await publisher.close();
  });
});

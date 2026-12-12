import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  nextEvent,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../../__tests__/helpers/redisTestHelper.js";
import {
  connectRedisClients,
  createRedisClient,
  type RedisClients,
  RedisConnectError,
  reconnectDelayMs,
} from "../clients.js";

const FAIL_FAST_MS = 1_000;

describe("createRedisClient", () => {
  it("logs an emitted error instead of throwing it", () => {
    const logs = createCapturingLogger();
    const client = createRedisClient("command", {
      url: "redis://127.0.0.1:1",
      connectTimeoutMs: 100,
      commandTimeoutMs: 100,
      logger: logs.logger,
    });

    expect(() => client.emit("error", new Error("socket closed"))).not.toThrow();
    expect(logs.byEvent("redis_client_error")).toEqual([
      expect.objectContaining({
        level: 40,
        redis_client: "command",
        error_name: "Error",
        error_message: "socket closed",
      }),
    ]);
  });

  it("redacts URL credentials from logged error messages", () => {
    const logs = createCapturingLogger();
    const client = createRedisClient("subscriber", {
      url: "redis://127.0.0.1:1",
      connectTimeoutMs: 100,
      commandTimeoutMs: 100,
      logger: logs.logger,
    });

    client.emit("error", new Error("cannot reach redis://user:hunter2@cache:6379"));

    expect(logs.text()).not.toContain("hunter2");
    expect(logs.byEvent("redis_client_error")[0]?.error_message).toBe(
      "cannot reach redis://[REDACTED]@cache:6379",
    );
  });

  it("pings by default more often than a 10 minute idle limit", () => {
    const logs = createCapturingLogger();
    const client = createRedisClient("subscriber", {
      url: "rediss://127.0.0.1:1",
      connectTimeoutMs: 100,
      logger: logs.logger,
    });

    expect(client.options?.pingInterval).toBeGreaterThan(0);
    expect(client.options?.pingInterval).toBeLessThan(10 * 60_000);
  });
});

describe("reconnectDelayMs", () => {
  it("backs off exponentially up to a cap", () => {
    expect(reconnectDelayMs(0)).toBeGreaterThanOrEqual(100);
    expect(reconnectDelayMs(0)).toBeLessThan(200);
    expect(reconnectDelayMs(3)).toBeGreaterThanOrEqual(800);
    expect(reconnectDelayMs(30)).toBeLessThan(2_100);
  });
});

describe("connectRedisClients", () => {
  it("rejects within a bounded time when Redis is unreachable, without logging the password", async () => {
    const logs = createCapturingLogger();
    const started = Date.now();

    await expect(
      connectRedisClients({
        url: "redis://user:hunter2@127.0.0.1:1",
        connectTimeoutMs: 200,
        commandTimeoutMs: 200,
        logger: logs.logger,
      }),
    ).rejects.toBeInstanceOf(RedisConnectError);

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(logs.byEvent("redis_client_error").length).toBeGreaterThan(0);
    expect(logs.text()).not.toContain("hunter2");
  });
});

describeWithRedis("Redis clients during an outage", (redis) => {
  let proxy: RedisProxy;
  let clients: RedisClients;
  let unhandled: ProcessFailureTracker;
  const logs = createCapturingLogger();

  beforeEach(async () => {
    unhandled = trackProcessFailures();
    proxy = await startRedisProxy(redis.url);
    clients = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 500,
      commandTimeoutMs: 500,
      logger: logs.logger,
    });
  });

  afterEach(async () => {
    await clients.close();
    await proxy.stop();
    unhandled.dispose();
  });

  it("rejects a command in flight when the connection drops", async () => {
    const key = `${redis.uniqueKeyPrefix()}blocked`;
    const blocked = clients.command.sendCommand(["BLPOP", key, "5"]);
    const started = Date.now();

    await proxy.stop();

    await expect(blocked).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(FAIL_FAST_MS);
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("rejects new commands quickly while Redis is down", async () => {
    const lostConnection = new Promise<void>((resolve) => {
      clients.command.once("error", () => resolve());
    });
    await proxy.stop();
    await lostConnection;
    const started = Date.now();

    await expect(clients.command.ping()).rejects.toThrow();
    await expect(clients.command.publish("channel", "message")).rejects.toThrow();

    expect(Date.now() - started).toBeLessThan(FAIL_FAST_MS);
    expect(logs.byEvent("redis_client_error").length).toBeGreaterThan(0);
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("closes without hanging when Redis is down", async () => {
    await proxy.stop();
    const started = Date.now();

    await clients.close();

    expect(Date.now() - started).toBeLessThan(FAIL_FAST_MS);
    expect(clients.command.isOpen).toBe(false);
    expect(clients.subscriber.isOpen).toBe(false);
  });

  it("closes a ready client within its deadline while Redis stops answering", async () => {
    proxy.pause();
    const inFlight = clients.command.ping().then(
      () => "answered",
      () => "rejected",
    );
    const started = Date.now();

    await clients.close();

    const elapsed = Date.now() - started;
    // The paused reply holds close() until the deadline frees it.
    expect(elapsed).toBeGreaterThanOrEqual(clients.commandTimeoutMs - 50);
    expect(elapsed).toBeLessThan(clients.commandTimeoutMs + 300);
    expect(clients.command.isOpen).toBe(false);
    proxy.resume();
    await expect(inFlight).resolves.toMatch(/answered|rejected/);
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("destroys a disconnected client on close and rejects its queued commands", async () => {
    const slow = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 500,
      commandTimeoutMs: 3_000,
      logger: logs.logger,
    });
    const lostConnection = nextEvent(slow.subscriber, "error");
    await proxy.stop();
    await lostConnection;
    const queued = slow.subscriber
      .subscribe("queued-channel", () => undefined)
      .then(
        () => "subscribed",
        () => "rejected",
      );
    const started = Date.now();

    await slow.close();

    expect(Date.now() - started).toBeLessThan(500);
    await expect(queued).resolves.toBe("rejected");
    expect(slow.subscriber.isOpen).toBe(false);
  });

  it("serves commands while Redis is up", async () => {
    await expect(clients.command.ping()).resolves.toBe("PONG");
  });
});

describeWithRedis("Redis clients on an idle connection", (redis) => {
  let clients: RedisClients | undefined;

  afterEach(async () => {
    await clients?.close();
    clients = undefined;
  });

  it("pings on both connections, the subscriber while subscribed", async () => {
    const logs = createCapturingLogger();
    clients = await connectRedisClients({
      url: redis.url,
      connectTimeoutMs: 500,
      commandTimeoutMs: 500,
      pingIntervalMs: 50,
      logger: logs.logger,
    });
    await clients.subscriber.subscribe(`${redis.uniqueKeyPrefix()}idle`, () => undefined);

    await Promise.all([
      nextEvent(clients.command, "ping-interval"),
      nextEvent(clients.subscriber, "ping-interval"),
    ]);

    expect(logs.byEvent("redis_client_error")).toEqual([]);
  });
});

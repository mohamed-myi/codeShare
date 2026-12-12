import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  let proxy: RedisProxy;
  let clients: RedisClients;
  let logs: ReturnType<typeof createCapturingLogger>;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    unhandled = trackProcessFailures();
    logs = createCapturingLogger();
    proxy = await startRedisProxy(redis.url);
    clients = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 500,
      commandTimeoutMs: 200,
      pingIntervalMs: 50,
      logger: logs.logger,
    });
  });

  afterEach(async () => {
    await clients.close();
    await proxy.stop();
    unhandled.dispose();
  });

  async function subscribeCollector(channel: string): Promise<string[]> {
    const received: string[] = [];
    await clients.subscriber.subscribe(channel, (message) => {
      received.push(message);
    });
    return received;
  }

  // The Socket.io adapter subscribes with patterns.
  async function pSubscribeCollector(channel: string): Promise<string[]> {
    const received: string[] = [];
    await clients.subscriber.pSubscribe(`${channel}:*`, (message) => {
      received.push(message);
    });
    return received;
  }

  it("keeps a healthy idle connection without reconnecting it", async () => {
    const channel = `${redis.uniqueKeyPrefix()}idle`;
    const received = await subscribeCollector(channel);

    await new Promise((resolve) => setTimeout(resolve, 400));
    await clients.command.publish(channel, "still here");

    await vi.waitFor(() => expect(received).toEqual(["still here"]));
    expect(logs.byEvent("redis_connection_unresponsive")).toEqual([]);
    expect(logs.byEvent("redis_ping_failed")).toEqual([]);
    expect(logs.byEvent("redis_client_error")).toEqual([]);
  });

  it.each([
    { kind: "channel", subscribe: subscribeCollector, publishTo: (base: string) => base },
    { kind: "pattern", subscribe: pSubscribeCollector, publishTo: (base: string) => `${base}:x` },
  ])("reconnects both clients after an unanswered PING and restores a $kind subscription", async ({
    subscribe,
    publishTo,
  }) => {
    const channel = `${redis.uniqueKeyPrefix()}restored`;
    const received = await subscribe(channel);

    // Replies stop but the TCP connection stays up, like a link that drops packets.
    proxy.pause();
    await vi.waitFor(
      () => {
        const roles = logs.byEvent("redis_connection_unresponsive").map((e) => e.redis_client);
        expect(roles).toEqual(expect.arrayContaining(["command", "subscriber"]));
      },
      { timeout: 2_000 },
    );
    const ready = Promise.all([
      nextEvent(clients.command, "ready"),
      nextEvent(clients.subscriber, "ready"),
    ]);
    proxy.resume();
    await ready;

    await clients.command.publish(publishTo(channel), "after reconnect");
    await vi.waitFor(() => expect(received).toEqual(["after reconnect"]));
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });
});

describeWithRedis("Redis clients after an event loop stall", (redis) => {
  let clients: RedisClients;
  let logs: ReturnType<typeof createCapturingLogger>;
  let proxy: RedisProxy | undefined;

  async function connect(commandTimeoutMs: number, url: string): Promise<void> {
    logs = createCapturingLogger();
    clients = await connectRedisClients({
      url,
      connectTimeoutMs: 500,
      commandTimeoutMs,
      pingIntervalMs: 50,
      logger: logs.logger,
    });
  }

  /**
   * Blocks the loop once, after the command client's next PING starts its deadline.
   * "afterWrite" stalls once node-redis has written the PING, so the PONG arrives during the stall.
   * "beforeWrite" stalls before the write, so the PING leaves only after the deadline.
   */
  function stallOnNextCommandPing(
    stallMs: number,
    when: "afterWrite" | "beforeWrite",
  ): Promise<void> {
    const realPing = clients.command.ping.bind(clients.command);
    const schedule = when === "afterWrite" ? setImmediate : queueMicrotask;
    let hasStalled = false;
    return new Promise<void>((resolve) => {
      vi.spyOn(clients.command, "ping").mockImplementation(() => {
        const reply = realPing();
        if (!hasStalled) {
          hasStalled = true;
          schedule(() => {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stallMs);
            resolve();
          });
        }
        return reply;
      });
    });
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await clients.close();
    await proxy?.stop();
    proxy = undefined;
  });

  it("doesn't reconnect when the PING reply is readable as its deadline fires", async () => {
    // Direct to Redis: the in-process proxy can't forward while the loop is blocked.
    await connect(200, redis.url);
    // Isolates the command client: a subscriber PING queued behind the stall isn't this case.
    vi.spyOn(clients.subscriber, "ping").mockResolvedValue("PONG");

    // 50ms past the deadline: the timer fires before the waiting reply is read.
    await stallOnNextCommandPing(250, "afterWrite");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(logs.byEvent("redis_connection_unresponsive")).toEqual([]);
    expect(logs.byEvent("redis_client_ready")).toHaveLength(2);
  });

  it("doesn't reconnect when a long stall held the PING until after its deadline", async () => {
    // Through the proxy, the reply needs several loop turns, so it's never back in 1.
    proxy = await startRedisProxy(redis.url);
    await connect(100, proxy.url);
    vi.spyOn(clients.subscriber, "ping").mockResolvedValue("PONG");

    await stallOnNextCommandPing(300, "beforeWrite");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(logs.byEvent("redis_connection_unresponsive")).toEqual([]);
    expect(logs.byEvent("redis_client_ready")).toHaveLength(2);
  });
});

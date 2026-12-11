import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  nextEvent,
  startRedisProxy,
  trackProcessFailures,
} from "../../../__tests__/helpers/redisTestHelper.js";
import {
  createTestClient,
  createTestServer,
  waitForEvent,
} from "../../../__tests__/helpers/socketTestHelper.js";
import { createLogger } from "../../logger.js";
import { connectRedisClients } from "../clients.js";
import { RedisDeadlineError } from "../deadline.js";
import { attachRedisAdapter, withCaughtRejections } from "../socketIoAdapter.js";

const logger = createLogger("silent");

describeWithRedis("Socket.io Redis adapter", (redis) => {
  const cleanups: Array<() => Promise<void>> = [];
  const sockets: ClientSocket[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function connectClients(url = redis.url, clientLogger: Logger = logger) {
    const clients = await connectRedisClients({
      url,
      connectTimeoutMs: 1_000,
      commandTimeoutMs: 1_000,
      logger: clientLogger,
    });
    cleanups.push(() => clients.close());
    return clients;
  }

  async function startServer(keyPrefix: string, url = redis.url, serverLogger: Logger = logger) {
    const clients = await connectClients(url, serverLogger);
    const server = await createTestServer();
    cleanups.push(server.cleanup);
    await attachRedisAdapter(server.io, { clients, keyPrefix, logger: serverLogger });
    return { ...server, clients };
  }

  function joinOnConnect(io: Server, room: string): void {
    io.on("connection", (socket) => {
      void socket.join(room);
      socket.emit("test:joined");
    });
  }

  it("delivers a room emit from server B to a socket joined on server A", async () => {
    const keyPrefix = redis.uniqueKeyPrefix();
    const serverA = await startServer(keyPrefix);
    const serverB = await startServer(keyPrefix);
    joinOnConnect(serverA.io, "room-a");

    const client = createTestClient(serverA.port, "abc-xyz");
    sockets.push(client);
    await waitForEvent(client, "test:joined");

    const received = waitForEvent(client, "test:broadcast");
    serverB.io.to("room-a").emit("test:broadcast", { text: "from server B" });

    await expect(received).resolves.toEqual({ text: "from server B" });
  });

  it("puts every adapter channel under the key prefix", async () => {
    const keyPrefix = redis.uniqueKeyPrefix();
    await startServer(keyPrefix);
    const inspector = await connectClients();

    const channels = await inspector.command.sendCommand(["PUBSUB", "CHANNELS", `${keyPrefix}*`]);

    expect(Array.isArray(channels) && channels.length > 0).toBe(true);
  });

  it("keeps local delivery and logs the failed publish while Redis is down", async () => {
    const logs = createCapturingLogger();
    const unhandled = trackProcessFailures();
    cleanups.push(async () => unhandled.dispose());
    const proxy = await startRedisProxy(redis.url);
    cleanups.push(() => proxy.stop());
    const server = await startServer(redis.uniqueKeyPrefix(), proxy.url, logs.logger);
    joinOnConnect(server.io, "room-a");
    const client = createTestClient(server.port, "abc-xyz");
    sockets.push(client);
    await waitForEvent(client, "test:joined");

    const lostConnection = new Promise<void>((resolve) => {
      server.clients.command.once("error", () => resolve());
    });
    await proxy.stop();
    await lostConnection;
    const received = waitForEvent(client, "test:broadcast");
    server.io.to("room-a").emit("test:broadcast", { text: "local" });

    await expect(received).resolves.toEqual({ text: "local" });
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
    expect(logs.byEvent("socketio_redis_adapter_command_failed")).toContainEqual(
      expect.objectContaining({ method: "publish" }),
    );
  });

  it("rejects at the deadline when Redis stops answering during attach", async () => {
    const unhandled = trackProcessFailures();
    cleanups.push(async () => unhandled.dispose());
    const proxy = await startRedisProxy(redis.url);
    cleanups.push(() => proxy.stop());
    const clients = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 1_000,
      commandTimeoutMs: 300,
      logger,
    });
    cleanups.push(() => clients.close());
    // Runs before clients.close(), so close() doesn't wait for held replies.
    cleanups.push(async () => proxy.resume());
    const server = await createTestServer();
    cleanups.push(server.cleanup);
    proxy.pause();
    const started = Date.now();

    await expect(
      attachRedisAdapter(server.io, { clients, keyPrefix: redis.uniqueKeyPrefix(), logger }),
    ).rejects.toBeInstanceOf(RedisDeadlineError);

    expect(Date.now() - started).toBeLessThan(800);
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("delivers room emits from another server again after a reconnect", async () => {
    const keyPrefix = redis.uniqueKeyPrefix();
    const proxy = await startRedisProxy(redis.url);
    cleanups.push(() => proxy.stop());
    const serverA = await startServer(keyPrefix, proxy.url);
    const serverB = await startServer(keyPrefix);
    joinOnConnect(serverA.io, "room-a");
    const client = createTestClient(serverA.port, "abc-xyz");
    sockets.push(client);
    await waitForEvent(client, "test:joined");

    const { command, subscriber } = serverA.clients;
    const lost = Promise.all([nextEvent(command, "error"), nextEvent(subscriber, "error")]);
    await proxy.stop();
    await lost;
    // node-redis emits ready after its resubscribe replies.
    const ready = Promise.all([nextEvent(command, "ready"), nextEvent(subscriber, "ready")]);
    await proxy.restore();
    await ready;

    const received = waitForEvent(client, "test:broadcast");
    serverB.io.to("room-a").emit("test:broadcast", { text: "after reconnect" });

    await expect(received).resolves.toEqual({ text: "after reconnect" });
  });
});

describe("withCaughtRejections", () => {
  it("logs a rejected publish instead of leaving it unhandled", async () => {
    const onRejected = vi.fn();
    const failure = new Error("connection lost");
    const client = {
      publish: vi.fn(() => Promise.reject(failure)),
      sendCommand: vi.fn(() => Promise.resolve("OK")),
    };

    const wrapped = withCaughtRejections(client, ["publish"], onRejected);

    await expect(wrapped.publish()).resolves.toBeUndefined();
    expect(onRejected).toHaveBeenCalledWith("publish", failure);
    await expect(wrapped.sendCommand()).resolves.toBe("OK");
  });

  it("keeps other methods bound to the original client", () => {
    class Counter {
      #count = 0;
      increment(): number {
        this.#count += 1;
        return this.#count;
      }
    }

    const wrapped = withCaughtRejections(new Counter(), [], vi.fn());

    expect(wrapped.increment()).toBe(1);
    expect(typeof wrapped.increment).toBe("function");
  });
});

import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import net from "node:net";
import { createClient } from "redis";
import { beforeAll, describe } from "vitest";

export type RedisTestMode =
  | { kind: "skip" }
  | { kind: "run"; url: string }
  | { kind: "fail"; reason: string };

export interface RedisTestContext {
  /** Connection URL of the test Redis. Only read it inside hooks and tests. */
  readonly url: string;
  /** A fresh key prefix, so suites sharing one Redis don't see each other's keys. */
  uniqueKeyPrefix(): string;
}

const PROBE_TIMEOUT_MS = 2_000;

/**
 * The one rule for Redis-backed suites: skip when TEST_REDIS_URL is unset,
 * except under REQUIRE_REDIS_TESTS=1, where a missing or unreachable Redis fails.
 */
export function resolveRedisTestMode(env: NodeJS.ProcessEnv): RedisTestMode {
  const url = env.TEST_REDIS_URL?.trim();
  if (url) return { kind: "run", url };
  if (env.REQUIRE_REDIS_TESTS === "1") {
    return { kind: "fail", reason: "REQUIRE_REDIS_TESTS=1 but TEST_REDIS_URL is unset" };
  }
  return { kind: "skip" };
}

export function uniqueRedisKeyPrefix(): string {
  return `codeshare-test:${randomUUID()}:`;
}

export async function assertRedisReachable(url: string): Promise<void> {
  const probe = createClient({
    url,
    socket: { connectTimeout: PROBE_TIMEOUT_MS, reconnectStrategy: false },
  });
  probe.on("error", () => undefined);
  try {
    await probe.connect();
    await probe.ping();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Test Redis from TEST_REDIS_URL is unreachable: ${reason}`);
  } finally {
    if (probe.isOpen) probe.destroy();
  }
}

export interface RedisProxy {
  /** TEST_REDIS_URL with its host and port replaced by the proxy's. */
  readonly url: string;
  /** Holds Redis replies until resume(), like a Redis that stops answering. */
  pause(): void;
  /** Sends the held replies and forwards new ones again. */
  resume(): void;
  /** Stops listening and drops every open connection, like a Redis outage. */
  stop(): Promise<void>;
  /** Listens again on the same port, so clients can reconnect. */
  restore(): Promise<void>;
}

/** Resolves on the next emit. Unlike events.once, an 'error' emit doesn't reject it. */
export function nextEvent(emitter: EventEmitter, event: string): Promise<void> {
  return new Promise<void>((resolve) => {
    emitter.once(event, () => resolve());
  });
}

interface ProxiedConnection {
  readonly downstream: net.Socket;
  readonly upstream: net.Socket;
  readonly heldReplies: Buffer[];
}

/** A TCP proxy in front of the test Redis, so a test can cut or stall the connection. */
export async function startRedisProxy(redisUrl: string): Promise<RedisProxy> {
  const target = new URL(redisUrl);
  const connections = new Set<ProxiedConnection>();
  let isPaused = false;
  const server = net.createServer((downstream) => {
    const upstream = net.connect(Number(target.port || 6379), target.hostname);
    const connection: ProxiedConnection = { downstream, upstream, heldReplies: [] };
    const drop = () => {
      downstream.destroy();
      upstream.destroy();
      connections.delete(connection);
    };
    connections.add(connection);
    for (const socket of [downstream, upstream]) {
      socket.on("error", drop);
      socket.on("close", drop);
    }
    downstream.on("data", (chunk: Buffer) => upstream.write(chunk));
    upstream.on("data", (chunk: Buffer) => {
      if (isPaused) connection.heldReplies.push(chunk);
      else downstream.write(chunk);
    });
  });
  const port = await listenOnLoopback(server, 0);
  const url = new URL(redisUrl);
  url.hostname = "127.0.0.1";
  url.port = String(port);

  return {
    url: url.toString(),
    pause: () => {
      isPaused = true;
    },
    resume: () => {
      isPaused = false;
      for (const connection of connections) {
        for (const chunk of connection.heldReplies.splice(0)) connection.downstream.write(chunk);
      }
    },
    stop: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const connection of [...connections]) {
        connection.downstream.destroy();
        connection.upstream.destroy();
      }
      connections.clear();
      await closed;
    },
    restore: async () => {
      await listenOnLoopback(server, port);
    },
  };
}

function listenOnLoopback(server: net.Server, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Proxy did not expose a bound port"));
    });
  });
}

export interface ProcessFailureTracker {
  readonly failures: unknown[];
  /** Waits one macrotask turn, so Node reports rejections left without a handler. */
  settle(): Promise<void>;
  dispose(): void;
}

/** Records unhandled rejections and uncaught exceptions until disposed. */
export function trackProcessFailures(): ProcessFailureTracker {
  const failures: unknown[] = [];
  const record = (reason: unknown) => {
    failures.push(reason);
  };
  process.on("unhandledRejection", record);
  process.on("uncaughtException", record);
  return {
    failures,
    settle: () => new Promise<void>((resolve) => setImmediate(resolve)),
    dispose: () => {
      process.off("unhandledRejection", record);
      process.off("uncaughtException", record);
    },
  };
}

/** Declares a suite that needs a real Redis, following resolveRedisTestMode. */
export function describeWithRedis(name: string, body: (redis: RedisTestContext) => void): void {
  const mode = resolveRedisTestMode(process.env);
  const context: RedisTestContext = {
    url: mode.kind === "run" ? mode.url : "",
    uniqueKeyPrefix: uniqueRedisKeyPrefix,
  };

  if (mode.kind === "skip") {
    describe.skip(name, () => body(context));
    return;
  }

  describe(name, () => {
    beforeAll(async () => {
      if (mode.kind === "fail") throw new Error(mode.reason);
      await assertRedisReachable(mode.url);
    });
    body(context);
  });
}

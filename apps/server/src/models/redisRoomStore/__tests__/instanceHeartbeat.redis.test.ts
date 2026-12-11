import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
} from "../../../__tests__/helpers/redisRoomStoreFixtures.js";
import {
  describeWithRedis,
  nextEvent,
  type RedisProxy,
  startRedisProxy,
} from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../../lib/redis/clients.js";
import {
  InstanceHeartbeat,
  type InstanceHeartbeatOptions,
  instanceKey,
} from "../instanceHeartbeat.js";

const TTL_MS = 10_000;
const INTERVAL_MS = 50;
const DEADLINE_MS = 200;
const WAIT = { timeout: 3_000, interval: 20 };

describeWithRedis("InstanceHeartbeat on Redis", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;
  const heartbeats: InstanceHeartbeat[] = [];

  beforeAll(async () => {
    clients = await connectTestClients(redis.url, { commandTimeoutMs: DEADLINE_MS });
  });

  afterAll(async () => {
    await clients.close();
  });

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
  });

  afterEach(async () => {
    await Promise.all(heartbeats.splice(0).map((heartbeat) => heartbeat.close()));
    await deleteKeysUnder(clients, keyPrefix);
  });

  function heartbeat(options: Partial<InstanceHeartbeatOptions> = {}): InstanceHeartbeat {
    const created = new InstanceHeartbeat({
      client: clients.command,
      commandTimeoutMs: clients.commandTimeoutMs,
      keyPrefix,
      instanceId: randomUUID(),
      logger: createCapturingLogger().logger,
      ttlMs: TTL_MS,
      intervalMs: INTERVAL_MS,
      ...options,
    });
    heartbeats.push(created);
    return created;
  }

  /** Starts a heartbeat and waits until it trusts its own view of Redis. */
  async function trustedHeartbeat(): Promise<InstanceHeartbeat> {
    const self = heartbeat();
    await self.start();
    await vi.waitFor(async () => {
      expect(await self.isInstanceAlive(randomUUID())).toBe("dead");
    }, WAIT);
    return self;
  }

  it("writes the key with a TTL on start, and only that instance is alive", async () => {
    const self = await trustedHeartbeat();

    const ttl = await clients.command.pTTL(instanceKey(keyPrefix, self.instanceId));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(TTL_MS);
    expect(await self.isInstanceAlive(self.instanceId)).toBe("alive");
  });

  it("refreshes the TTL on each beat", async () => {
    const self = heartbeat();
    await self.start();
    const key = instanceKey(keyPrefix, self.instanceId);
    await clients.command.pExpire(key, 500);

    await self.beat();

    expect(await clients.command.pTTL(key)).toBeGreaterThan(TTL_MS - 1_000);
  });

  it("refreshes the TTL from its timer", async () => {
    const self = heartbeat({ intervalMs: 20 });
    await self.start();
    const key = instanceKey(keyPrefix, self.instanceId);
    await clients.command.pExpire(key, 5_000);

    await vi.waitFor(async () => {
      expect(await clients.command.pTTL(key)).toBeGreaterThan(TTL_MS - 1_000);
    }, WAIT);
  });

  it("is dead for other instances right after close", async () => {
    const self = heartbeat();
    const other = await trustedHeartbeat();
    await self.start();

    await self.close();

    expect(await clients.command.exists(instanceKey(keyPrefix, self.instanceId))).toBe(0);
    expect(await other.isInstanceAlive(self.instanceId)).toBe("dead");
  });

  it("expires on its own when the instance stops beating without closing", async () => {
    const crashed = heartbeat({ ttlMs: 100 });
    const other = await trustedHeartbeat();
    await crashed.beat();
    expect(await other.isInstanceAlive(crashed.instanceId)).toBe("alive");

    await vi.waitFor(async () => {
      expect(await other.isInstanceAlive(crashed.instanceId)).toBe("dead");
    }, WAIT);
  });
});

describeWithRedis("InstanceHeartbeat when Redis fails", (redis) => {
  let proxy: RedisProxy;
  let proxied: RedisClients;
  let inspector: RedisClients;
  let keyPrefix: string;
  let logs: CapturedLogs;
  let self: InstanceHeartbeat;

  beforeEach(async () => {
    keyPrefix = redis.uniqueKeyPrefix();
    logs = createCapturingLogger();
    proxy = await startRedisProxy(redis.url);
    proxied = await connectTestClients(proxy.url, { commandTimeoutMs: DEADLINE_MS });
    inspector = await connectTestClients(redis.url);
  });

  afterEach(async () => {
    proxy.resume();
    await self.close();
    await proxied.close();
    await deleteKeysUnder(inspector, keyPrefix);
    await inspector.close();
    await proxy.stop();
  });

  function proxiedHeartbeat(intervalMs: number): InstanceHeartbeat {
    return new InstanceHeartbeat({
      client: proxied.command,
      commandTimeoutMs: DEADLINE_MS,
      keyPrefix,
      instanceId: randomUUID(),
      logger: logs.logger,
      ttlMs: TTL_MS,
      intervalMs,
    });
  }

  it("says unknown, not dead, during an outage and until its beats are trusted again", async () => {
    self = proxiedHeartbeat(INTERVAL_MS);
    const live = randomUUID();
    await inspector.command.set(instanceKey(keyPrefix, live), "1", { PX: TTL_MS });
    await self.start();
    const missing = randomUUID();
    await vi.waitFor(async () => {
      expect(await self.isInstanceAlive(missing)).toBe("dead");
    }, WAIT);

    proxy.pause();
    await vi.waitFor(() => {
      expect(logs.byEvent("instance_heartbeat_failed").length).toBeGreaterThan(0);
    }, WAIT);
    expect(await self.isInstanceAlive(missing)).toBe("unknown");
    expect(await self.isInstanceAlive(live)).toBe("unknown");

    proxy.resume();
    expect(await self.isInstanceAlive(missing)).toBe("unknown");
    await vi.waitFor(async () => {
      expect(await self.isInstanceAlive(missing)).toBe("dead");
    }, WAIT);
    expect(await self.isInstanceAlive(live)).toBe("alive");
  });

  it("beats as soon as the client reconnects", async () => {
    self = proxiedHeartbeat(60_000);
    await self.start();
    const key = instanceKey(keyPrefix, self.instanceId);
    const lost = nextEvent(proxied.command, "error");

    await proxy.stop();
    await lost;
    await inspector.command.del(key);
    const ready = nextEvent(proxied.command, "ready");
    await proxy.restore();
    await ready;

    await vi.waitFor(async () => {
      expect(await inspector.command.exists(key)).toBe(1);
    }, WAIT);
  });
});

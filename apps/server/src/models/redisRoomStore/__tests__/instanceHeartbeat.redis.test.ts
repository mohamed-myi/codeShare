import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
} from "../../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../../lib/redis/clients.js";
import {
  InstanceHeartbeat,
  type InstanceHeartbeatOptions,
  instanceKey,
} from "../instanceHeartbeat.js";

const TTL_MS = 10_000;

describeWithRedis("InstanceHeartbeat on Redis", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;
  const heartbeats: InstanceHeartbeat[] = [];

  beforeAll(async () => {
    clients = await connectTestClients(redis.url);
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
      ...options,
    });
    heartbeats.push(created);
    return created;
  }

  it("writes the key with a TTL on start, and only that instance is alive", async () => {
    const self = heartbeat();

    await self.start();

    const ttl = await clients.command.pTTL(instanceKey(keyPrefix, self.instanceId));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(TTL_MS);
    expect(await self.isInstanceAlive(self.instanceId)).toBe(true);
    expect(await self.isInstanceAlive(randomUUID())).toBe(false);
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

    await vi.waitFor(
      async () => {
        expect(await clients.command.pTTL(key)).toBeGreaterThan(TTL_MS - 1_000);
      },
      { timeout: 2_000, interval: 20 },
    );
  });

  it("is gone for other instances right after close", async () => {
    const self = heartbeat();
    const other = heartbeat();
    await self.start();

    await self.close();

    expect(await clients.command.exists(instanceKey(keyPrefix, self.instanceId))).toBe(0);
    expect(await other.isInstanceAlive(self.instanceId)).toBe(false);
  });

  it("expires on its own when the instance stops beating without closing", async () => {
    const crashed = heartbeat({ ttlMs: 100 });
    const other = heartbeat();
    await crashed.beat();
    expect(await other.isInstanceAlive(crashed.instanceId)).toBe(true);

    await vi.waitFor(
      async () => {
        expect(await other.isInstanceAlive(crashed.instanceId)).toBe(false);
      },
      { timeout: 2_000, interval: 25 },
    );
  });
});

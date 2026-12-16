import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
} from "../../../__tests__/helpers/redisRoomStoreFixtures.js";
import {
  describeWithRedis,
  type RedisProxy,
  startRedisProxy,
} from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../../lib/redis/clients.js";
import { RedisDeadlineError } from "../../../lib/redis/deadline.js";
import {
  createRedisInterviewerStore,
  interviewerLeaseKey,
  interviewerStateKey,
} from "../redisInterviewerStore.js";
import { scorecard, storedState } from "./interviewerFixtures.js";
import { registerInterviewerStoreContract } from "./interviewerStoreContract.js";

// Long enough that no lease runs out by accident; tests that need one gone expire it.
const LEASE_TTL_MS = 10_000;
const STATE_TTL_MS = 60_000;
const ROOM = "abc-xyz";

describeWithRedis("Redis InterviewerStore", (redis) => {
  let clients: RedisClients;
  // A 2nd connection, like another process ending the lease.
  let admin: RedisClients;
  let keyPrefix: string;

  beforeAll(async () => {
    admin = await connectTestClients(redis.url);
  });

  afterAll(async () => {
    await admin.close();
  });

  async function expireLease(): Promise<void> {
    const leaseKey = interviewerLeaseKey(keyPrefix, ROOM);
    await admin.command.pExpire(leaseKey, 1);
    await vi.waitFor(async () => expect(await admin.command.exists(leaseKey)).toBe(0));
  }

  async function openStore(url = redis.url, commandTimeoutMs = 1_000) {
    const storeClients = await connectTestClients(url, { commandTimeoutMs });
    return {
      clients: storeClients,
      store: createRedisInterviewerStore({
        client: storeClients.command,
        commandTimeoutMs,
        keyPrefix,
        leaseTtlMs: LEASE_TTL_MS,
        stateTtlMs: STATE_TTL_MS,
      }),
    };
  }

  registerInterviewerStoreContract("redis", {
    makeStore: async () => {
      keyPrefix = redis.uniqueKeyPrefix();
      const opened = await openStore();
      clients = opened.clients;
      return opened.store;
    },
    passLeaseTtl: expireLease,
    writeRawState: async (roomCode, raw) => {
      await clients.command.set(interviewerStateKey(keyPrefix, roomCode), raw);
    },
    cleanup: async () => {
      await deleteKeysUnder(clients, keyPrefix);
      await clients.close();
    },
  });

  describe("keys and expiry", () => {
    let store: ReturnType<typeof createRedisInterviewerStore>;

    beforeEach(async () => {
      keyPrefix = redis.uniqueKeyPrefix();
      ({ clients, store } = await openStore());
    });

    afterEach(async () => {
      await deleteKeysUnder(clients, keyPrefix);
      await clients.close();
    });

    it("keeps the state and the lease under the key prefix with their TTLs", async () => {
      await store.acquireLease(ROOM, "token-1");
      await store.save(ROOM, "token-1", storedState());

      const stateTtl = await clients.command.pTTL(interviewerStateKey(keyPrefix, ROOM));
      const leaseTtl = await clients.command.pTTL(interviewerLeaseKey(keyPrefix, ROOM));
      expect(interviewerStateKey(keyPrefix, ROOM)).toBe(`${keyPrefix}interviewer:${ROOM}`);
      expect(interviewerLeaseKey(keyPrefix, ROOM)).toBe(`${keyPrefix}interviewer-lease:${ROOM}`);
      expect(stateTtl).toBeGreaterThan(STATE_TTL_MS - 1_000);
      expect(leaseTtl).toBeGreaterThan(0);
      expect(leaseTtl).toBeLessThanOrEqual(LEASE_TTL_MS);
    });

    it("refreshes saved chat and scorecard after lease release without creating missing keys", async () => {
      const state = storedState({ lastScorecard: scorecard(), scorecard: { step: "announced" } });
      await store.acquireLease(ROOM, "token-1");
      await store.save(ROOM, "token-1", state);
      await store.releaseLease(ROOM, "token-1");
      const key = interviewerStateKey(keyPrefix, ROOM);
      await clients.command.pExpire(key, 2_000);

      await store.touchMany([ROOM, "def-xyz"]);

      expect(await clients.command.pTTL(key)).toBeGreaterThan(STATE_TTL_MS - 1_000);
      expect(await store.load(ROOM)).toEqual(state);
      expect(await store.load("def-xyz")).toBeNull();
      expect(await clients.command.exists(interviewerLeaseKey(keyPrefix, ROOM))).toBe(0);
    });

    it("refreshes the state TTL when the holder renews", async () => {
      await store.acquireLease(ROOM, "token-1");
      await store.save(ROOM, "token-1", storedState());
      await clients.command.pExpire(interviewerStateKey(keyPrefix, ROOM), 5_000);

      await store.renewLease(ROOM, "token-1");

      const stateTtl = await clients.command.pTTL(interviewerStateKey(keyPrefix, ROOM));
      expect(stateTtl).toBeGreaterThan(STATE_TTL_MS - 1_000);
    });
  });

  describe("when a reply is late", () => {
    let proxy: RedisProxy;

    beforeEach(async () => {
      keyPrefix = redis.uniqueKeyPrefix();
      clients = await connectTestClients(redis.url);
      proxy = await startRedisProxy(redis.url);
    });

    afterEach(async () => {
      proxy.resume();
      await deleteKeysUnder(clients, keyPrefix);
      await clients.close();
      await proxy.stop();
    });

    it("lets a release by token undo a take whose reply missed the deadline", async () => {
      const late = await openStore(proxy.url, 200);
      proxy.pause();

      await expect(late.store.acquireLease(ROOM, "token-late")).rejects.toBeInstanceOf(
        RedisDeadlineError,
      );
      const release = late.store.releaseLease(ROOM, "token-late").catch(() => undefined);
      proxy.resume();
      await release;

      const fresh = await openStore();
      expect(await fresh.store.acquireLease(ROOM, "token-new")).toBe(true);
      await fresh.clients.close();
      await late.clients.close();
    });
  });
});

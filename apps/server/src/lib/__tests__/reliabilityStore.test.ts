import { beforeEach, describe, expect, it, vi } from "vitest";
import { OVERFLOW_LIMIT_MULTIPLIER } from "../fixedWindowTable.js";
import { MemoryReliabilityStore, RedisReliabilityStore } from "../reliabilityStore.js";

describe("MemoryReliabilityStore", () => {
  let store: MemoryReliabilityStore;

  beforeEach(() => {
    store = new MemoryReliabilityStore();
  });

  it("retains the latest runner access state independently of daily usage", async () => {
    expect(await store.getRunnerAccess()).toBeNull();
    await store.recordRunnerAccess("rejected", 0);
    expect(await store.getRunnerAccess()).toEqual({
      status: "rejected",
      changedAt: new Date(0).toISOString(),
    });
    await store.recordRunnerAccess("accepting", 1);
    expect(await store.getRunnerAccess()).toEqual({
      status: "accepting",
      changedAt: new Date(1).toISOString(),
    });
    expect((await store.getUsageSnapshot()).judge0).toBe(0);
    await store.clear();
    expect(await store.getRunnerAccess()).toBeNull();
  });

  it("enforces fixed-window limits per bucket and key", async () => {
    await expect(
      store.consumeFixedWindow({
        bucket: "ws-connect",
        key: "192.0.2.10",
        limit: 2,
        windowMs: 60_000,
        now: 1_000,
      }),
    ).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
    await store.consumeFixedWindow({
      bucket: "ws-connect",
      key: "192.0.2.10",
      limit: 2,
      windowMs: 60_000,
      now: 1_000,
    });

    const rejected = await store.consumeFixedWindow({
      bucket: "ws-connect",
      key: "192.0.2.10",
      limit: 2,
      windowMs: 60_000,
      now: 31_000,
    });

    expect(rejected).toEqual({ allowed: false, retryAfterSeconds: 30 });
    await expect(
      store.consumeFixedWindow({
        bucket: "join-attempt",
        key: "192.0.2.10",
        limit: 2,
        windowMs: 60_000,
        now: 31_000,
      }),
    ).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it("resets fixed-window limits when the window expires", async () => {
    await store.consumeFixedWindow({
      bucket: "imports",
      key: "198.51.100.2",
      limit: 1,
      windowMs: 60_000,
      now: 1_000,
    });

    const result = await store.consumeFixedWindow({
      bucket: "imports",
      key: "198.51.100.2",
      limit: 1,
      windowMs: 60_000,
      now: 61_001,
    });

    expect(result.allowed).toBe(true);
  });

  it("reserves daily quotas atomically per resource and UTC day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-01-01T12:00:00Z"));

    await expect(store.reserveDailyQuota({ resource: "judge0", limit: 2 })).resolves.toMatchObject({
      allowed: true,
      used: 1,
    });
    await store.reserveDailyQuota({ resource: "judge0", limit: 2 });
    await expect(store.reserveDailyQuota({ resource: "judge0", limit: 2 })).resolves.toMatchObject({
      allowed: false,
      used: 2,
      retryAfterSeconds: expect.any(Number),
    });
    await expect(store.reserveDailyQuota({ resource: "llm", limit: 2 })).resolves.toMatchObject({
      allowed: true,
      used: 1,
    });

    vi.setSystemTime(new Date("2099-01-02T00:00:01Z"));
    await expect(store.reserveDailyQuota({ resource: "judge0", limit: 2 })).resolves.toMatchObject({
      allowed: true,
      used: 1,
    });
    vi.useRealTimers();
  });

  it("reports daily usage snapshots and clears in-memory state", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-01-01T12:00:00Z"));
    await store.reserveDailyQuota({ resource: "judge0", limit: 10 });
    await store.reserveDailyQuota({ resource: "imports", limit: 10 });

    await expect(store.getUsageSnapshot()).resolves.toEqual({
      judge0: 1,
      imports: 1,
      llm: 0,
    });

    await store.clear();
    await expect(store.getUsageSnapshot()).resolves.toEqual({
      judge0: 0,
      imports: 0,
      llm: 0,
    });
    vi.useRealTimers();
  });

  it("reports healthy memory-store status", async () => {
    await expect(store.health()).resolves.toEqual({ available: true, kind: "memory" });
  });
});

describe("MemoryReliabilityStore fixed-window cleanup", () => {
  const consume = (
    store: MemoryReliabilityStore,
    key: string,
    now: number,
    options: { bucket?: string; limit?: number } = {},
  ) =>
    store.consumeFixedWindow({
      bucket: options.bucket ?? "http:GET:/limited",
      key,
      limit: options.limit ?? 1,
      windowMs: 1_000,
      now,
    });

  it("removes expired windows on the periodic sweep", async () => {
    const store = new MemoryReliabilityStore({ sweepEveryInserts: 3 });
    await consume(store, "198.51.100.1", 1_000);
    await consume(store, "198.51.100.2", 1_000);
    expect(store.fixedWindowCount()).toBe(2);

    await consume(store, "198.51.100.3", 5_000);

    expect(store.fixedWindowCount()).toBe(1);
  });

  it("keeps live windows through a sweep", async () => {
    const store = new MemoryReliabilityStore({ sweepEveryInserts: 2 });
    await consume(store, "198.51.100.1", 1_000);

    await consume(store, "198.51.100.2", 1_500);

    expect(store.fixedWindowCount()).toBe(2);
    await expect(consume(store, "198.51.100.1", 1_600)).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("keeps an existing key's count when its bucket is full", async () => {
    const store = new MemoryReliabilityStore({ maxWindowsPerBucket: 2 });
    await consume(store, "198.51.100.1", 1_000);
    await consume(store, "198.51.100.2", 1_000);
    for (let index = 3; index <= 10; index += 1) {
      await consume(store, `198.51.100.${index}`, 1_000);
    }

    expect(store.fixedWindowCount()).toBe(2);
    await expect(consume(store, "198.51.100.1", 1_100)).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("doesn't let a flood in one bucket change counts in another", async () => {
    const store = new MemoryReliabilityStore({ maxWindowsPerBucket: 2 });
    const login = { bucket: "http:POST:/api/access/login" };
    await consume(store, "198.51.100.1", 1_000, login);

    for (let index = 0; index < 20; index += 1) {
      await consume(store, `203.0.113.${index}`, 1_000);
    }

    await expect(consume(store, "198.51.100.1", 1_100, login)).resolves.toMatchObject({
      allowed: false,
    });
    await expect(consume(store, "198.51.100.2", 1_100, login)).resolves.toMatchObject({
      allowed: true,
    });
  });

  it("limits keys beyond capacity together, up to the aggregate overflow limit", async () => {
    const store = new MemoryReliabilityStore({ maxWindowsPerBucket: 1 });
    const limit = { limit: 2 };
    const aggregateLimit = 2 * OVERFLOW_LIMIT_MULTIPLIER;
    await consume(store, "198.51.100.1", 1_000, limit);

    const overflowResults: boolean[] = [];
    for (let index = 0; index < aggregateLimit; index += 1) {
      overflowResults.push((await consume(store, `203.0.113.${index}`, 1_000, limit)).allowed);
    }
    const pastLimitNewKey = await consume(store, "192.0.2.1", 1_000, limit);
    const pastLimitRepeatKey = await consume(store, "203.0.113.0", 1_000, limit);

    expect(overflowResults.every(Boolean)).toBe(true);
    expect(pastLimitNewKey.allowed).toBe(false);
    expect(pastLimitRepeatKey.allowed).toBe(false);
    expect(store.fixedWindowCount()).toBe(1);
  });

  it("logs one warning per overflow window when a bucket saturates", async () => {
    const warn = vi.fn();
    const store = new MemoryReliabilityStore({ maxWindowsPerBucket: 1, logger: { warn } });
    await consume(store, "198.51.100.1", 1_000);
    for (const key of ["198.51.100.2", "198.51.100.3", "198.51.100.4"]) {
      await consume(store, key, 1_000);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "rate_limit_bucket_saturated",
        bucket: "http:GET:/limited",
      }),
      expect.any(String),
    );

    await consume(store, "198.51.100.5", 5_000);
    await consume(store, "198.51.100.6", 5_000);

    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("frees capacity when a bucket's windows expire", async () => {
    const store = new MemoryReliabilityStore({ maxWindowsPerBucket: 1 });
    await consume(store, "198.51.100.1", 1_000);

    await consume(store, "198.51.100.2", 5_000);

    expect(store.fixedWindowCount()).toBe(1);
    await expect(consume(store, "198.51.100.2", 5_100)).resolves.toMatchObject({
      allowed: false,
    });
    await expect(consume(store, "198.51.100.3", 5_100)).resolves.toMatchObject({
      allowed: true,
    });
  });
});

describe("RedisReliabilityStore reply validation", () => {
  function storeReplying(reply: (command: string[]) => unknown) {
    const sendCommand = vi.fn(async (command: string[]) => reply(command));
    return {
      store: new RedisReliabilityStore({
        client: { sendCommand },
        keyPrefix: "t:",
        commandTimeoutMs: 1_000,
      }),
      sendCommand,
    };
  }

  it("rejects a malformed quota script reply", async () => {
    const { store } = storeReplying(() => ["1", "two"]);

    await expect(
      store.consumeFixedWindow({ bucket: "join", key: "a", limit: 1, windowMs: 60_000 }),
    ).rejects.toThrow("Unexpected Redis quota response.");
    await expect(store.reserveDailyQuota({ resource: "llm", limit: 1 })).rejects.toThrow(
      "Unexpected Redis quota response.",
    );
  });

  it("reads a counter that isn't a whole number as 0", async () => {
    const { store } = storeReplying((command) => (command[1]?.includes("judge0") ? "12abc" : "3"));

    await expect(store.getUsageSnapshot()).resolves.toEqual({ judge0: 0, imports: 3, llm: 3 });
  });

  it("deletes only the known runner key when KEYS returns invalid counter names", async () => {
    const { store, sendCommand } = storeReplying(() => [1, 2]);

    await store.clear();

    expect(sendCommand.mock.calls.map(([command]) => command)).toEqual([
      ["KEYS", "t:fixed:*"],
      ["KEYS", "t:daily:*"],
      ["DEL", "t:runner:access"],
    ]);
  });
});

import type { StatusHistoryBucket } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryCache, HistoryLoadTimeoutError } from "../historyCache.js";

const REFRESH_MS = 60_000;
const TIMEOUT_MS = 1_000;

function makeBucket(activeRooms: number): StatusHistoryBucket {
  return {
    bucketTs: "2026-07-17T12:01:00.000Z",
    activeRooms,
    socketConnections: 1,
    executionsCompleted: 0,
    executionLatencyP50: null,
    executionLatencyP95: null,
    heapUsedMB: 50,
    eventLoopLagMs: 1,
  };
}

const stored = [makeBucket(7)];
const local = [makeBucket(1)];

function buildCache(load: () => Promise<StatusHistoryBucket[]>) {
  const onLoadError = vi.fn();
  const cache = createHistoryCache({
    load,
    fallback: () => local,
    refreshMs: REFRESH_MS,
    timeoutMs: TIMEOUT_MS,
    onLoadError,
  });
  return { cache, onLoadError };
}

function neverSettles(): Promise<StatusHistoryBucket[]> {
  return new Promise(() => {});
}

describe("createHistoryCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves the loaded history without reloading inside the interval", async () => {
    const load = vi.fn().mockResolvedValue(stored);
    const { cache } = buildCache(load);

    await expect(cache.get()).resolves.toEqual(stored);
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    await expect(cache.get()).resolves.toEqual(stored);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reloads once the interval has passed", async () => {
    const load = vi.fn().mockResolvedValue(stored);
    const { cache } = buildCache(load);

    await cache.get();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await cache.get();

    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shares one load between concurrent calls", async () => {
    let resolveLoad: (history: StatusHistoryBucket[]) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<StatusHistoryBucket[]>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const { cache } = buildCache(load);

    const results = Promise.all([cache.get(), cache.get(), cache.get()]);
    resolveLoad(stored);

    await expect(results).resolves.toEqual([stored, stored, stored]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("falls back when the load fails and waits for the next interval to retry", async () => {
    const error = new Error("database unavailable");
    const load = vi.fn().mockRejectedValue(error);
    const { cache, onLoadError } = buildCache(load);

    await expect(cache.get()).resolves.toEqual(local);
    await expect(cache.get()).resolves.toEqual(local);
    expect(load).toHaveBeenCalledTimes(1);
    expect(onLoadError).toHaveBeenCalledWith(error);

    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await cache.get();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("falls back when the load takes longer than the timeout", async () => {
    const { cache, onLoadError } = buildCache(neverSettles);

    const result = cache.get();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    await expect(result).resolves.toEqual(local);
    expect(onLoadError).toHaveBeenCalledWith(expect.any(HistoryLoadTimeoutError));
  });

  it("stores a result that arrives after the timeout", async () => {
    let resolveLoad: (history: StatusHistoryBucket[]) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<StatusHistoryBucket[]>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const { cache } = buildCache(load);

    const first = cache.get();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await expect(first).resolves.toEqual(local);

    resolveLoad(stored);
    await vi.advanceTimersByTimeAsync(0);
    await expect(cache.get()).resolves.toEqual(stored);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not start a second load while the first is unsettled", async () => {
    const load = vi.fn(neverSettles);
    const { cache } = buildCache(load);

    const first = cache.get();
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 3);
    await expect(first).resolves.toEqual(local);

    const second = cache.get();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await expect(second).resolves.toEqual(local);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("starts the next load once a slow load settles and the interval has passed", async () => {
    let rejectLoad: (error: Error) => void = () => {};
    const load = vi
      .fn<() => Promise<StatusHistoryBucket[]>>()
      .mockImplementationOnce(
        () =>
          new Promise<StatusHistoryBucket[]>((_resolve, reject) => {
            rejectLoad = reject;
          }),
      )
      .mockResolvedValueOnce(stored);
    const { cache } = buildCache(load);

    const first = cache.get();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await expect(first).resolves.toEqual(local);

    rejectLoad(new Error("Query read timeout"));
    await vi.advanceTimersByTimeAsync(0);
    await expect(cache.get()).resolves.toEqual(stored);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads after the clock steps back", async () => {
    const load = vi.fn().mockResolvedValue(stored);
    const { cache } = buildCache(load);

    await cache.get();
    vi.setSystemTime(new Date("2026-07-17T11:00:00.000Z"));
    await cache.get();

    expect(load).toHaveBeenCalledTimes(2);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { Unsubscribe } from "../../../lib/roomBus.js";
import { RoomWatches } from "../roomWatches.js";

const ROOM = "abc-xyz";

function deferredSubscribe() {
  let confirm = (): void => undefined;
  let fail = (_error: Error): void => undefined;
  const unsubscribe = vi.fn<Unsubscribe>().mockResolvedValue(undefined);
  const subscribe = vi.fn(
    () =>
      new Promise<Unsubscribe>((resolve, reject) => {
        confirm = () => resolve(unsubscribe);
        fail = reject;
      }),
  );
  return { subscribe, unsubscribe, confirm: () => confirm(), fail: (error: Error) => fail(error) };
}

describe("RoomWatches", () => {
  it("reports a room as watched only once the bus confirms the subscribe", async () => {
    const bus = deferredSubscribe();
    const watches = new RoomWatches({ subscribe: bus.subscribe }, () => undefined);

    const watching = watches.watch(ROOM);
    expect(watches.isWatching(ROOM)).toBe(false);
    bus.confirm();
    await watching;

    expect(watches.isWatching(ROOM)).toBe(true);
  });

  it("shares 1 subscribe between callers and forgets a failed one, so the next watch retries", async () => {
    const bus = deferredSubscribe();
    const watches = new RoomWatches({ subscribe: bus.subscribe }, () => undefined);

    const first = watches.watch(ROOM);
    const second = watches.watch(ROOM);
    bus.fail(new Error("subscribe failed"));

    await expect(first).rejects.toThrow("subscribe failed");
    await expect(second).rejects.toThrow("subscribe failed");
    expect(bus.subscribe).toHaveBeenCalledTimes(1);
    expect(watches.isWatching(ROOM)).toBe(false);
    expect(watches.roomCodes()).toEqual([]);

    const retry = watches.watch(ROOM);
    bus.confirm();
    await retry;
    expect(bus.subscribe).toHaveBeenCalledTimes(2);
    expect(watches.isWatching(ROOM)).toBe(true);
  });

  it("unsubscribes a watch that was stopped while its subscribe was in flight", async () => {
    const bus = deferredSubscribe();
    const watches = new RoomWatches({ subscribe: bus.subscribe }, () => undefined);
    const watching = watches.watch(ROOM);

    const stopping = watches.unwatch(ROOM);
    bus.confirm();
    await Promise.all([watching, stopping]);

    expect(bus.unsubscribe).toHaveBeenCalledTimes(1);
    expect(watches.isWatching(ROOM)).toBe(false);
  });
});

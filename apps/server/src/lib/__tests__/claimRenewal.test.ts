import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_RENEW_INTERVAL_MS,
  claimRenewIntervalMs,
  startClaimRenewal,
} from "../claimRenewal.js";

function heldRenewal() {
  let resolve: (shouldContinue: boolean) => void = () => {};
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("claimRenewIntervalMs", () => {
  it("uses the fixed interval for the default stale window", () => {
    expect(claimRenewIntervalMs(45_000)).toBe(CLAIM_RENEW_INTERVAL_MS);
  });

  it("renews 3 times per stale window when the window is short", () => {
    expect(claimRenewIntervalMs(900)).toBe(300);
  });
});

describe("startClaimRenewal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renews once per interval, starting 1 interval after the start", async () => {
    const renew = vi.fn(async () => true);
    const renewal = startClaimRenewal(100, renew);

    await vi.advanceTimersByTimeAsync(99);
    expect(renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(renew).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(renew).toHaveBeenCalledTimes(3);

    await renewal.stop();
  });

  it("leaves no timer pending after stop", async () => {
    const renew = vi.fn(async () => true);
    const renewal = startClaimRenewal(100, renew);
    await vi.advanceTimersByTimeAsync(250);

    await renewal.stop();

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it("stops renewing once a renewal says to stop", async () => {
    const renew = vi.fn(async () => false);
    const renewal = startClaimRenewal(100, renew);

    await vi.advanceTimersByTimeAsync(500);

    expect(renew).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await renewal.stop();
  });

  it("waits for a slow renewal before it schedules the next one", async () => {
    const slow = heldRenewal();
    const renew = vi.fn(async () => true).mockReturnValueOnce(slow.promise);
    const renewal = startClaimRenewal(100, renew);

    await vi.advanceTimersByTimeAsync(500);
    expect(renew).toHaveBeenCalledTimes(1);
    slow.resolve(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).toHaveBeenCalledTimes(2);

    await renewal.stop();
  });

  it("waits in stop for a renewal in flight and schedules no more", async () => {
    const slow = heldRenewal();
    const renew = vi.fn(() => slow.promise);
    const renewal = startClaimRenewal(100, renew);
    await vi.advanceTimersByTimeAsync(100);

    let isStopped = false;
    const stopping = renewal.stop().then(() => {
      isStopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(isStopped).toBe(false);
    slow.resolve(true);
    await stopping;

    expect(vi.getTimerCount()).toBe(0);
    expect(renew).toHaveBeenCalledTimes(1);
  });
});

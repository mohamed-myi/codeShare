import { describe, expect, it } from "vitest";
import { PendingWork } from "../pendingWork.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function isSettled(promise: Promise<void>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
}

describe("PendingWork", () => {
  it("drains at once when nothing runs", async () => {
    await expect(new PendingWork().drain()).resolves.toBeUndefined();
  });

  it("drains only after every tracked promise settles", async () => {
    const work = new PendingWork();
    const first = deferred();
    const second = deferred();
    work.track(first.promise);
    work.track(second.promise);

    const drained = work.drain();
    first.resolve();

    expect(await isSettled(drained)).toBe(false);
    second.resolve();
    await expect(drained).resolves.toBeUndefined();
  });

  it("drains after a rejection and leaves the rejection to its owner", async () => {
    const work = new PendingWork();
    const failing = deferred();
    work.track(failing.promise);
    const owner = expect(failing.promise).rejects.toThrow("store closed");

    failing.reject(new Error("store closed"));

    await expect(work.drain()).resolves.toBeUndefined();
    await owner;
  });

  it("forgets settled work", async () => {
    const work = new PendingWork();
    work.track(Promise.resolve());
    await work.drain();
    const hung = new Promise<void>(() => undefined);

    expect(await isSettled(work.drain())).toBe(true);
    work.track(hung);
    expect(await isSettled(work.drain())).toBe(false);
  });
});

// @ts-check
import { setTimeout as delay } from "node:timers/promises";

/**
 * Polls until `check` returns a truthy value, the deadline passes, or the signal aborts.
 * @template T
 * @param {() => T | Promise<T>} check
 * @param {{timeoutMs: number, what: string, signal?: AbortSignal, intervalMs?: number}} options
 * @returns {Promise<NonNullable<T>>}
 */
export async function waitUntil(check, { timeoutMs, what, signal, intervalMs = 50 }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return /** @type {NonNullable<T>} */ (value);
    if (signal?.aborted) throw new Error(`Interrupted while waiting for ${what}`);
    if (Date.now() >= deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await delay(intervalMs);
  }
}

/**
 * Waits a fixed time unless the signal aborts first.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export async function pause(ms, signal) {
  if (signal?.aborted) throw new Error("Interrupted");
  await delay(ms, undefined, signal ? { signal } : undefined).catch(() => {
    throw new Error("Interrupted");
  });
}

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
export function expect(condition, message) {
  if (!condition) throw new Error(message);
}

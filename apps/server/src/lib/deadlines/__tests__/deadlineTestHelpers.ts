import { expect, vi } from "vitest";
import type { Deadline, DeadlineHandler } from "../deadline.js";

export const ROOM = "abc-xyz";
export const OTHER_ROOM = "def-uvw";
const WAIT_TIMEOUT_MS = 5_000;

export function dueIn(ms: number, subject: string, roomCode = ROOM): Deadline {
  return { kind: "grace_expiry", roomCode, subject, dueAt: Date.now() + ms };
}

export function dueNow(subject: string, roomCode = ROOM): Deadline {
  return dueIn(0, subject, roomCode);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Runs for each call; `attempt` counts calls for the same subject, from 1. */
export type HandlerBehavior = (deadline: Deadline, attempt: number) => Promise<void>;

export interface DeadlineRecorder {
  readonly calls: Deadline[];
  readonly handler: DeadlineHandler;
  callsFor(subject: string): Deadline[];
  waitForCalls(subject: string, count?: number): Promise<void>;
  waitForTotal(count: number): Promise<void>;
}

export function recordDeadlines(behavior?: HandlerBehavior): DeadlineRecorder {
  const calls: Deadline[] = [];
  const callsFor = (subject: string) => calls.filter((call) => call.subject === subject);
  const handler: DeadlineHandler = async (deadline) => {
    calls.push(deadline);
    await behavior?.(deadline, callsFor(deadline.subject).length);
  };
  return {
    calls,
    handler,
    callsFor,
    waitForCalls: (subject, count = 1) =>
      vi.waitFor(() => expect(callsFor(subject).length).toBeGreaterThanOrEqual(count), {
        timeout: WAIT_TIMEOUT_MS,
        interval: 5,
      }),
    waitForTotal: (count) =>
      vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(count), {
        timeout: WAIT_TIMEOUT_MS,
        interval: 5,
      }),
  };
}

/** Waits until `read` returns `expected`. */
export function waitForValue<T>(read: () => Promise<T>, expected: T): Promise<void> {
  return vi.waitFor(async () => expect(await read()).toEqual(expected), {
    timeout: WAIT_TIMEOUT_MS,
    interval: 10,
  });
}

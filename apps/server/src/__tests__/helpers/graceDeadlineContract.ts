import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlineKey } from "../../lib/deadlines/deadline.js";
import {
  type DeadlineSetup,
  type DeadlineSetupKind,
  expectRunsEndResolved,
  type RecordedRun,
  SUITE,
  WAIT,
} from "./roomDeadlineHarness.js";
import { countEvents } from "./roomLifecycleTestHelper.js";

const GRACE_MS = 300;
const LONG_GRACE_MS = 10_000;
// Long enough that the early run lands well before the end.
const EARLY_FIRE_GRACE_MS = 1_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function graceKey(roomCode: string, userId: string): DeadlineKey {
  return { kind: "grace_expiry", roomCode, subject: userId };
}

/** Grace period tests that every setup must pass. */
export function registerGraceDeadlineTests(kind: DeadlineSetupKind): void {
  describe(`grace period deadlines: ${kind.name}`, SUITE, () => {
    let setup: DeadlineSetup;

    beforeEach(async () => {
      setup = await kind.open();
    });

    afterEach(async () => {
      await setup.close();
    });

    /** Alice on the first instance, Bob on the second. */
    async function seatAliceAndBob(graceMs: number) {
      const [first, second] = await setup.start(2);
      const roomCode = await setup.createRoom({ graceMs });
      const alice = await setup.join(first, roomCode, "Alice");
      const bob = await setup.join(second, roomCode, "Bob");
      return { first, second, roomCode, alice, bob };
    }

    const userIds = async (roomCode: string) =>
      (await setup.readRoom(roomCode))?.users.map((user) => user.id);
    const outcomes = (runs: RecordedRun[], subject: string) =>
      runs.filter((run) => run.deadline.subject === subject).map((run) => run.outcome);
    const graceRunsFor = (userId: string) =>
      outcomes(
        setup.runs().filter((run) => run.deadline.kind === "grace_expiry"),
        userId,
      );
    const waitForPending = (count: number) =>
      vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(count), WAIT);

    it("removes a disconnected user after the grace period, with the same events as before", async () => {
      const { roomCode, alice, bob } = await seatAliceAndBob(GRACE_MS);
      const left = countEvents(bob.client, SocketEvents.USER_LEFT);
      const rotations = countEvents(bob.client, SocketEvents.YJS_TOKEN_ROTATED);

      alice.client.disconnect();

      await vi.waitFor(
        async () => expect(await userIds(roomCode)).toEqual([bob.joined.userId]),
        WAIT,
      );
      await vi.waitFor(() => expect(rotations()).toBe(1), WAIT);
      await waitForPending(0);
      expect(left()).toBe(1);
      expectRunsEndResolved(graceRunsFor(alice.joined.userId));
      expect((await setup.readRoom(roomCode))?.yjsToken).not.toBe(alice.joined.yjsToken);
    });

    it("cancels the removal when the user reconnects first", async () => {
      const { first, roomCode, alice } = await seatAliceAndBob(LONG_GRACE_MS);
      alice.client.disconnect();
      await waitForPending(1);

      const back = await setup.join(first, roomCode, "Alice", alice.joined.reconnectToken);

      expect(back.joined.userId).toBe(alice.joined.userId);
      await waitForPending(0);
      expect(graceRunsFor(alice.joined.userId)).toEqual([]);
      const user = (await setup.readRoom(roomCode))?.users.find(
        (candidate) => candidate.id === alice.joined.userId,
      );
      expect(user?.connected).toBe(true);
    });

    it("keeps the deadline of a disconnect that comes right after a reconnect", async () => {
      const { first, roomCode, alice, bob } = await seatAliceAndBob(GRACE_MS);
      alice.client.disconnect();
      await waitForPending(1);

      const back = await setup.join(first, roomCode, "Alice", alice.joined.reconnectToken);
      back.client.disconnect();

      await vi.waitFor(
        async () => expect(await userIds(roomCode)).toEqual([bob.joined.userId]),
        WAIT,
      );
      await waitForPending(0);
    });

    it("reschedules a deadline that fires early once, then removes the user", async () => {
      const { first, roomCode, alice, bob } = await seatAliceAndBob(EARLY_FIRE_GRACE_MS);
      const aliceId = alice.joined.userId;
      alice.client.disconnect();
      await waitForPending(1);

      await first.deadlines.schedule({ ...graceKey(roomCode, aliceId), dueAt: Date.now() });

      await vi.waitFor(
        async () => expect(await userIds(roomCode)).toEqual([bob.joined.userId]),
        WAIT,
      );
      await waitForPending(0);
      await sleep(100);
      const runs = graceRunsFor(aliceId);
      // This test's early run, then the run that removes the user.
      expectRunsEndResolved(runs, ["resolved"]);
      // The disconnect's schedule, this test's, and 1 from each run that found the user not due.
      const schedules = setup.scheduled().filter((deadline) => deadline.subject === aliceId);
      expect(schedules).toHaveLength(runs.length + 1);
    });

    it("retries a handler whose store update failed, then removes the user", async () => {
      const { first, second, roomCode, alice, bob } = await seatAliceAndBob(GRACE_MS);
      let isFirstRun = true;
      for (const app of new Set([first, second])) {
        app.deadlines.beforeRun = (deadline) => {
          if (deadline.kind !== "grace_expiry" || !isFirstRun) return;
          isFirstRun = false;
          app.failNextUpdates(1);
        };
      }

      alice.client.disconnect();

      await vi.waitFor(
        async () => expect(await userIds(roomCode)).toEqual([bob.joined.userId]),
        WAIT,
      );
      await waitForPending(0);
      expectRunsEndResolved(graceRunsFor(alice.joined.userId), ["rejected"]);
      expect(setup.logEvents("deadline_handler_failed")).toEqual([
        expect.objectContaining({ deadline_kind: "grace_expiry", attempts: 1 }),
      ]);
    });

    it("cancels every deadline of a room that its last grace expiry destroys", async () => {
      const [app] = await setup.start(1);
      const roomCode = await setup.createRoom({ graceMs: GRACE_MS });
      const alice = await setup.join(app, roomCode, "Alice");
      const later = { kind: "hint_consent_timeout" as const, roomCode, subject: "request-1" };
      await app.deadlines.schedule({ ...later, dueAt: Date.now() + 60_000 });

      alice.client.disconnect();

      await vi.waitFor(async () => expect(await setup.readRoom(roomCode)).toBeUndefined(), WAIT);
      await waitForPending(0);
      expect(setup.runs().filter((run) => run.deadline.subject === "request-1")).toEqual([]);
    });
  });
}

import type { HintPendingPayload, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONSENT_MS,
  type DeadlineSetup,
  type DeadlineSetupKind,
  expectRunsEndResolved,
  type SeatedClient,
  SUITE,
  WAIT,
} from "./roomDeadlineHarness.js";
import { countEvents } from "./roomLifecycleTestHelper.js";
import { waitForEvent } from "./socketTestHelper.js";

const GRACE_MS = 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Hint consent timeout tests that every setup must pass. */
export function registerHintDeadlineTests(kind: DeadlineSetupKind): void {
  describe(`hint consent deadlines: ${kind.name}`, SUITE, () => {
    let setup: DeadlineSetup;

    beforeEach(async () => {
      setup = await kind.open();
    });

    afterEach(async () => {
      await setup.close();
    });

    /** Alice on the first instance asks; Bob on the second sees the prompt. */
    async function openRequest() {
      const [first, second] = await setup.start(2);
      const roomCode = await setup.createRoom({ graceMs: GRACE_MS });
      const alice = await setup.join(first, roomCode, "Alice");
      const bob = await setup.join(second, roomCode, "Bob");
      const denied = countEvents(alice.client, SocketEvents.HINT_DENIED);
      const bobSyncs = recordSyncs(bob);
      const prompt = waitForEvent<HintPendingPayload>(bob.client, SocketEvents.HINT_PENDING);
      alice.client.emit(SocketEvents.HINT_REQUEST);
      const { requestId } = await prompt;
      return { first, roomCode, alice, bob, denied, bobSyncs, requestId };
    }

    function recordSyncs(seated: SeatedClient): RoomState[] {
      const syncs: RoomState[] = [];
      seated.client.on(SocketEvents.ROOM_SYNC, (state: RoomState) => syncs.push(state));
      return syncs;
    }

    const consentRunsFor = (requestId: string) =>
      setup
        .runs()
        .filter((run) => run.deadline.subject === requestId)
        .map((run) => run.outcome);
    const waitForPending = (count: number) =>
      vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(count), WAIT);

    it("times out a request nobody answers once, with a scheduler on every instance", async () => {
      const { roomCode, denied, bobSyncs, requestId } = await openRequest();

      await vi.waitFor(() => expect(denied()).toBe(1), WAIT);
      await waitForPending(0);
      await sleep(CONSENT_MS);

      expect(denied()).toBe(1);
      expect(bobSyncs.at(-1)?.pendingHintRequest).toBeNull();
      expectRunsEndResolved(consentRunsFor(requestId));
      expect((await setup.readRoom(roomCode))?.pendingHintRequest).toBeNull();
    });

    it("cancels the timeout when the request is approved", async () => {
      const { alice, bob, denied, requestId } = await openRequest();
      const done = waitForEvent(alice.client, SocketEvents.HINT_DONE);

      bob.client.emit(SocketEvents.HINT_APPROVE, { requestId });

      await done;
      await waitForPending(0);
      await sleep(CONSENT_MS + 100);
      expect(denied()).toBe(0);
      expect(consentRunsFor(requestId)).toEqual([]);
    });

    it("cancels the timeout when the request is denied", async () => {
      const { bob, denied, requestId } = await openRequest();

      bob.client.emit(SocketEvents.HINT_DENY, { requestId });

      await vi.waitFor(() => expect(denied()).toBe(1), WAIT);
      await waitForPending(0);
      await sleep(CONSENT_MS + 100);
      expect(denied()).toBe(1);
      expect(consentRunsFor(requestId)).toEqual([]);
    });

    it("does nothing on a late duplicate run of a timeout", async () => {
      const { first, roomCode, denied, bobSyncs, requestId } = await openRequest();
      await vi.waitFor(() => expect(denied()).toBe(1), WAIT);
      await waitForPending(0);
      // The timeout's sync can reach Bob after Alice's denial, through the other instance.
      await vi.waitFor(() => expect(bobSyncs.at(-1)?.pendingHintRequest).toBeNull(), WAIT);
      const syncsBefore = bobSyncs.length;
      const runsBefore = consentRunsFor(requestId).length;

      await first.deadlines.schedule({
        kind: "hint_consent_timeout",
        roomCode,
        subject: requestId,
        dueAt: Date.now(),
      });

      await vi.waitFor(() => expect(consentRunsFor(requestId)).toHaveLength(runsBefore + 1), WAIT);
      await waitForPending(0);
      expect(consentRunsFor(requestId).at(-1)).toBe("resolved");
      expect(denied()).toBe(1);
      expect(bobSyncs).toHaveLength(syncsBefore);
    });
  });
}

import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerGraceDeadlineTests } from "../helpers/graceDeadlineContract.js";
import { registerHintDeadlineTests } from "../helpers/hintDeadlineContract.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import { type DeadlineSetup, WAIT } from "../helpers/roomDeadlineHarness.js";
import { redisDeadlineSetup } from "../helpers/roomDeadlineSetups.js";
import { countEvents } from "../helpers/roomLifecycleTestHelper.js";

// Long enough that the first instance is gone before the deadline is due.
const GRACE_MS = 1_000;

describeWithRedis("room deadlines on Redis", (redis) => {
  const kind = redisDeadlineSetup(redis);
  registerGraceDeadlineTests(kind);
  registerHintDeadlineTests(kind);

  describe("when an instance dies", () => {
    let setup: DeadlineSetup;

    beforeEach(async () => {
      setup = await kind.open();
    });

    afterEach(async () => {
      await setup.close();
    });

    it("removes a user who disconnected from it on the other instance, telling the room once", {
      timeout: 20_000,
    }, async () => {
      const [first, second] = await setup.start(2);
      const roomCode = await setup.createRoom({ graceMs: GRACE_MS });
      const alice = await setup.join(first, roomCode, "Alice");
      const bob = await setup.join(second, roomCode, "Bob");
      const left = countEvents(bob.client, SocketEvents.USER_LEFT);
      const rotations = countEvents(bob.client, SocketEvents.YJS_TOKEN_ROTATED);
      alice.client.disconnect();
      await vi.waitFor(() => expect(left()).toBe(1), WAIT);
      await vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(1), WAIT);

      await first.kill();

      await vi.waitFor(async () => {
        const users = (await setup.readRoom(roomCode))?.users.map((user) => user.id);
        expect(users).toEqual([bob.joined.userId]);
      }, WAIT);
      await vi.waitFor(() => expect(rotations()).toBe(1), WAIT);
      await vi.waitFor(async () => expect(await setup.pendingDeadlines()).toBe(0), WAIT);
      expect(left()).toBe(1);
      expect(first.deadlines.runs).toEqual([]);
      expect(second.deadlines.runs).toEqual([
        expect.objectContaining({
          deadline: expect.objectContaining({ kind: "grace_expiry", subject: alice.joined.userId }),
          outcome: "resolved",
        }),
      ]);
    });
  });
});

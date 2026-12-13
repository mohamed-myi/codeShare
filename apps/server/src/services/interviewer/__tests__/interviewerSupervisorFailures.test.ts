import type { InterviewerStatePayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { RedisDeadlineError } from "../../../lib/redis/deadline.js";
import { scorecardResponse } from "./interviewerFixtures.js";
import { LEASE_TTL_MS, type MemoryCluster, openMemoryCluster } from "./memorySupervisorFixture.js";
import {
  enableInterviewer,
  greetingsIn,
  overriding,
  payloadsOf,
  waitForSweeps,
} from "./supervisorHarness.js";

const MISSED = new RedisDeadlineError("evalsha", 1_000);

describe("InterviewerSupervisor when a step fails", () => {
  let cluster: MemoryCluster;
  let roomCode: string;

  async function sessionIdOf(): Promise<string | null | undefined> {
    return (await cluster.roomStore.get(roomCode))?.interviewerSessionId;
  }

  beforeEach(async () => {
    cluster = await openMemoryCluster();
    roomCode = cluster.roomCode;
  });

  afterEach(async () => {
    await cluster.close();
  });

  it("sends a scorecard whose save landed after its deadline, once", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    let hasMissed = false;
    const store = overriding(cluster.store, {
      save: async (code, token, state) => {
        const saved = await cluster.store.save(code, token, state);
        if (hasMissed || state.scorecard.step !== "generated") return saved;
        hasMissed = true;
        throw MISSED;
      },
    });
    const instance = cluster.launch({ agent: { complete }, store });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));

    await instance.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(async () => expect(await sessionIdOf()).toBeNull());
    expect(hasMissed).toBe(true);
    expect(cluster.logs.byEvent("interviewer_runner_started")).toHaveLength(2);
    expect(payloadsOf(instance.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("tells the room the scorecard failed when another runner takes over mid-scorecard", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    const a = cluster.launch({ agent: { complete } });
    await enableInterviewer(a, roomCode);
    await vi.waitFor(() => expect(greetingsIn(a.emitted)).toHaveLength(1));
    await a.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(payloadsOf(a.emitted, SocketEvents.SCORECARD_PENDING)).toHaveLength(1);
    a.local.delete(roomCode);
    const b = cluster.launch({ agent: { complete } });

    // A's lease runs out, like a process paused past its TTL.
    cluster.clock.advance(LEASE_TTL_MS + 1);

    await vi.waitFor(() =>
      expect(payloadsOf(b.emitted, SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1),
    );
    const [state] = payloadsOf<InterviewerStatePayload>(
      b.emitted,
      SocketEvents.INTERVIEWER_STATE,
    ).slice(-1);
    expect(state?.phase).toBe("coding");
    resolveAll(scorecardResponse);
    await vi.waitFor(() => expect(a.supervisor.isRunning(roomCode)).toBe(false));
    expect(payloadsOf([...a.emitted, ...b.emitted], SocketEvents.SCORECARD_READY)).toEqual([]);

    await b.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    resolveAll(scorecardResponse);
    await vi.waitFor(() =>
      expect(payloadsOf(b.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1),
    );
  });

  it("stops a runner whose lease check fails, so the next runner reports its scorecard", async () => {
    const complete = vi.fn().mockRejectedValue(new Error("model down"));
    let hasFailedCheck = false;
    const store = overriding(cluster.store, {
      holdsLease: async (code, token) => {
        // The check after the model call fails once.
        if (complete.mock.calls.length > 0 && !hasFailedCheck) {
          hasFailedCheck = true;
          throw MISSED;
        }
        return cluster.store.holdsLease(code, token);
      },
    });
    const instance = cluster.launch({ agent: { complete }, store });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    const failures = () =>
      payloadsOf<{ message: string }>(instance.emitted, SocketEvents.INTERVIEWER_ERROR).filter(
        ({ message }) => message.startsWith("Scorecard generation failed"),
      );

    await instance.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(() => expect(failures()).toHaveLength(1), { timeout: 2_000 });
    expect(hasFailedCheck).toBe(true);
    expect(cluster.logs.byEvent("interviewer_lease_check_failed")).toHaveLength(1);
    expect(cluster.logs.byEvent("interviewer_runner_started")).toHaveLength(2);
    expect((await cluster.roomStore.get(roomCode))?.pendingScorecard()).toBeNull();
    await waitForSweeps([instance]);
    expect(failures()).toHaveLength(1);
  });

  it("tells the room and logs once while only the interviewer store fails", async () => {
    let acquires = 0;
    const store = overriding(cluster.store, {
      acquireLease: async () => {
        acquires += 1;
        throw MISSED;
      },
      releaseLease: async () => {
        throw MISSED;
      },
    });
    const instance = cluster.launch({ store });

    await enableInterviewer(instance, roomCode);
    await waitForSweeps([instance], { count: 5 });

    expect(acquires).toBeGreaterThanOrEqual(5);
    expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(cluster.logs.byEvent("interviewer_takeover_failed")).toHaveLength(1);
  });

  it("re-checks the lease after a heartbeat lapse and stops before the next event", async () => {
    const complete = vi.fn();
    // Renewal far off, so only the lapse can find the lost lease.
    const instance = cluster.launch({ agent: { complete }, renewIntervalMs: 60_000 });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    // While this instance couldn't reach Redis, its lease expired and another took it.
    cluster.clock.advance(LEASE_TTL_MS);
    expect(await cluster.store.acquireLease(roomCode, "other-runner")).toBe(true);

    const rechecked = instance.supervisor.recheckLeases();
    await cluster.bus.publish(roomCode, {
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: "Cam",
    });
    await rechecked;

    expect(instance.supervisor.isRunning(roomCode)).toBe(false);
    expect(cluster.logs.byEvent("interviewer_lease_lost")).toHaveLength(1);
    await waitForSweeps([instance]);
    expect(complete).not.toHaveBeenCalled();
    expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(1);
  });
});

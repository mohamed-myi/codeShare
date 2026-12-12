import type { InterviewerMessage, InterviewerStatePayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { disableInterviewerOn } from "../interviewerRoom.js";
import { askResponse, OTHER_PROBLEM_ID, scorecardResponse } from "./interviewerFixtures.js";
import { type MemoryCluster, openMemoryCluster, storedStepOf } from "./memorySupervisorFixture.js";
import {
  type Emitted,
  enableInterviewer,
  failedRun,
  greetingsIn,
  overriding,
  payloadsOf,
  repliesIn,
  waitForSweeps,
} from "./supervisorHarness.js";

const NOTHING_TRACKED = { runner: false, lock: false, watch: false, notice: false };

function transcriptIdsOf(emitted: Emitted[]): string[] {
  const states = payloadsOf<InterviewerStatePayload>(emitted, SocketEvents.INTERVIEWER_STATE);
  return states.at(-1)?.transcript.map((message) => message.id) ?? [];
}

function messageIdsOf(emitted: Emitted[]): string[] {
  return payloadsOf<InterviewerMessage>(emitted, SocketEvents.INTERVIEWER_MESSAGE).map(
    (message) => message.id,
  );
}

describe("InterviewerSupervisor with memory stores", () => {
  let cluster: MemoryCluster;
  let roomCode: string;

  beforeEach(async () => {
    cluster = await openMemoryCluster();
    roomCode = cluster.roomCode;
  });

  afterEach(async () => {
    await cluster.close();
  });

  it("greets once, even when start is sent twice", async () => {
    const instance = cluster.launch();

    await enableInterviewer(instance, roomCode);
    await instance.supervisor.send(roomCode, { type: "interviewer_start" });
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    await waitForSweeps([instance]);

    expect(greetingsIn(instance.emitted)).toHaveLength(1);
    expect(cluster.logs.byEvent("interviewer_runner_started")).toHaveLength(1);
    expect(instance.supervisor.isRunning(roomCode)).toBe(true);
  });

  it("replies to a user message and to a failed run", async () => {
    const complete = vi.fn().mockResolvedValue(askResponse);
    const instance = cluster.launch({ agent: { complete } });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));

    await instance.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "I'll use a hash map.",
      authorName: "Cam",
    });
    await vi.waitFor(() => expect(repliesIn(instance)).toEqual(["approach_reply"]));
    await instance.supervisor.send(roomCode, { type: "execution_result", result: failedRun });

    await vi.waitFor(() =>
      expect(repliesIn(instance)).toEqual(["approach_reply", "execution_failed"]),
    );
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("ends the session once on End and starts a new one after a problem switch", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    const instance = cluster.launch({ agent: { complete } });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));

    await instance.supervisor.send(roomCode, { type: "interviewer_end" });
    await instance.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));
    expect(payloadsOf(instance.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
    // Kept for the next session's transcript.
    expect(storedStepOf(cluster)).toBe("announced");
    await expect(cluster.store.acquireLease(roomCode, "probe")).resolves.toBe(true);
    await cluster.store.releaseLease(roomCode, "probe");

    await waitForSweeps([instance]);
    expect(greetingsIn(instance.emitted)).toHaveLength(1);
    await cluster.roomStore.update(roomCode, (room) => {
      room.problemId = OTHER_PROBLEM_ID;
    });
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(2));
  });

  it("keeps the transcript after End and a problem switch", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(askResponse)
      .mockResolvedValue(scorecardResponse);
    const instance = cluster.launch({ agent: { complete } });
    await enableInterviewer(instance, roomCode);
    await instance.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "Map.",
      authorName: "Cam",
    });
    await vi.waitFor(() => expect(repliesIn(instance)).toEqual(["approach_reply"]));
    await instance.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));

    await cluster.roomStore.update(roomCode, (room) => {
      room.problemId = OTHER_PROBLEM_ID;
    });

    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(2));
    expect(transcriptIdsOf(instance.emitted)).toEqual(messageIdsOf(instance.emitted));
    expect(messageIdsOf(instance.emitted)).toHaveLength(4);
  });

  it("greets a problem picked while the scorecard generates once, and keeps the transcript", async () => {
    const evaluationIntervalMs = 20;
    const llm = createDeferredCompletion();
    const instance = cluster.launch({ agent: { complete: llm.complete, evaluationIntervalMs } });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    await instance.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(llm.complete).toHaveBeenCalledTimes(1));

    await cluster.roomStore.update(roomCode, (room) => {
      room.problemId = OTHER_PROBLEM_ID;
    });
    await new Promise((resolve) => setTimeout(resolve, 3 * evaluationIntervalMs));
    llm.resolveAll(scorecardResponse);

    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(2));
    await waitForSweeps([instance]);
    expect(greetingsIn(instance.emitted)).toHaveLength(2);
    expect(payloadsOf(instance.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(transcriptIdsOf(instance.emitted)).toEqual(messageIdsOf(instance.emitted));
  });

  it("starts with an empty transcript after End and turning the interviewer off and on", async () => {
    const instance = cluster.launch({
      agent: { complete: vi.fn().mockResolvedValue(scorecardResponse) },
    });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    await instance.supervisor.send(roomCode, { type: "interviewer_end" });
    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));

    await cluster.roomStore.update(roomCode, disableInterviewerOn);
    await instance.supervisor.send(roomCode, { type: "interviewer_stop" });
    await enableInterviewer(instance, roomCode);

    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(2));
    const secondGreeting = greetingsIn(instance.emitted)[1];
    expect(transcriptIdsOf(instance.emitted)).toEqual([secondGreeting?.id]);
  });

  it("stops the runner and deletes its state when the interviewer is turned off", async () => {
    const instance = cluster.launch();
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(cluster.states.has(roomCode)).toBe(true));

    await cluster.roomStore.update(roomCode, disableInterviewerOn);
    await instance.supervisor.send(roomCode, { type: "interviewer_stop" });

    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));
    expect(cluster.states.has(roomCode)).toBe(false);
  });

  it("keeps the state on shutdown, so the next runner resumes without a greeting", async () => {
    const first = cluster.launch();
    await enableInterviewer(first, roomCode);
    await first.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "Hash map.",
      authorName: "Cam",
    });
    await vi.waitFor(() =>
      expect(payloadsOf(first.emitted, SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(3),
    );
    await first.supervisor.close();

    const next = cluster.launch();

    await vi.waitFor(() => expect(transcriptIdsOf(next.emitted)).toHaveLength(3));
    expect(next.supervisor.isRunning(roomCode)).toBe(true);
    expect(greetingsIn(next.emitted)).toHaveLength(0);
  });

  it("deletes the state and lease and forgets the room when it is destroyed", async () => {
    const instance = cluster.launch();
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(cluster.states.has(roomCode)).toBe(true));
    expect(instance.supervisor.footprint(roomCode)).toMatchObject({
      runner: true,
      watch: true,
      notice: true,
    });

    instance.local.delete(roomCode);
    await cluster.roomStore.destroy(roomCode);
    await instance.supervisor.destroyInterviewer(roomCode);

    await vi.waitFor(() =>
      expect(instance.supervisor.footprint(roomCode)).toEqual(NOTHING_TRACKED),
    );
    expect(cluster.states.has(roomCode)).toBe(false);
    await expect(cluster.store.acquireLease(roomCode, "probe")).resolves.toBe(true);
  });

  it("deletes the keys once, where the room was removed, and stops the runner elsewhere", async () => {
    const destroy = vi.fn((code: string) => cluster.store.destroy(code));
    const store = overriding(cluster.store, { destroy });
    const holder = cluster.launch({ store });
    await enableInterviewer(holder, roomCode);
    await vi.waitFor(() => expect(holder.supervisor.isRunning(roomCode)).toBe(true));
    holder.local.delete(roomCode);
    const remover = cluster.launch({ store });
    remover.local.delete(roomCode);

    await cluster.roomStore.destroy(roomCode);
    // What each instance's room-destroy listeners run.
    await remover.supervisor.destroyInterviewer(roomCode);
    await holder.supervisor.forgetRoom(roomCode);

    expect(destroy).toHaveBeenCalledTimes(1);
    for (const instance of [holder, remover]) {
      expect(instance.supervisor.footprint(roomCode)).toEqual(NOTHING_TRACKED);
    }
    expect(cluster.states.has(roomCode)).toBe(false);
    await expect(cluster.store.acquireLease(roomCode, "probe")).resolves.toBe(true);
  });

  it("releases the lease and starts nothing when it closes while a runner loads", async () => {
    let releaseLoad: () => void = () => undefined;
    const loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    let isLoading = false;
    const store = overriding(cluster.store, {
      load: async (code) => {
        isLoading = true;
        await loadGate;
        return cluster.store.load(code);
      },
    });
    const instance = cluster.launch({ store });
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(isLoading).toBe(true));

    const closing = instance.supervisor.close();
    releaseLoad();
    await closing;

    await vi.waitFor(() =>
      expect(instance.supervisor.footprint(roomCode)).toMatchObject({
        runner: false,
        lock: false,
        watch: false,
      }),
    );
    expect(instance.supervisor.isRunning(roomCode)).toBe(false);
    await expect(cluster.store.acquireLease(roomCode, "probe")).resolves.toBe(true);
    expect(greetingsIn(instance.emitted)).toHaveLength(0);
  });

  it("turns the interviewer off with an error when the stored state is invalid", async () => {
    const instance = cluster.launch();
    cluster.states.set(roomCode, "{not json");
    await enableInterviewer(instance, roomCode);

    await vi.waitFor(() =>
      expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1),
    );
    const room = await cluster.roomStore.get(roomCode);
    expect(room?.interviewerEnabled).toBe(false);
    expect(cluster.states.has(roomCode)).toBe(false);
    expect(payloadsOf(instance.emitted, SocketEvents.ROOM_SYNC)).toHaveLength(1);
    expect(cluster.logs.byEvent("interviewer_state_invalid")).toHaveLength(1);
  });

  it("never logs message text", async () => {
    const instance = cluster.launch({
      agent: { complete: vi.fn().mockResolvedValue(askResponse) },
    });
    await enableInterviewer(instance, roomCode);
    await instance.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "my secret approach",
      authorName: "Cam",
    });
    await vi.waitFor(() =>
      expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(3),
    );

    expect(cluster.logs.text()).not.toContain("my secret approach");
    expect(cluster.logs.text()).not.toContain("complexity of that loop");
  });
});

import { EventEmitter } from "node:events";
import { SocketEvents } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRoomBus, type RoomBus } from "../../../lib/roomBus.js";
import { MemoryRoomStore } from "../../../models/MemoryRoomStore.js";
import { roomManager } from "../../../models/RoomManager.js";
import { disableInterviewerOn } from "../interviewerRoom.js";
import { MemoryInterviewerStore } from "../interviewerStore.js";
import { askResponse, OTHER_PROBLEM_ID, scorecardResponse } from "./interviewerFixtures.js";
import {
  enableInterviewer,
  failedRun,
  fakeAgentConfig,
  greetingsIn,
  payloadsOf,
  repliesIn,
  startInstance,
  type TestInstance,
} from "./supervisorHarness.js";

const LEASE_TTL_MS = 1_000;

describe("InterviewerSupervisor with memory stores", () => {
  let logs: CapturedLogs;
  let bus: RoomBus;
  let states: Map<string, string>;
  let store: MemoryInterviewerStore;
  let roomStore: MemoryRoomStore;
  let instances: TestInstance[];
  let roomCode: string;

  function launch(agent = fakeAgentConfig()): TestInstance {
    const instance = startInstance({
      bus,
      roomStore,
      store,
      logger: logs.logger,
      agent,
      local: new Set([roomCode]),
      renewIntervalMs: 200,
      sweepIntervalMs: 50,
    });
    instances.push(instance);
    return instance;
  }

  beforeEach(async () => {
    logs = createCapturingLogger();
    bus = createRoomBus({
      kind: "memory",
      keyPrefix: "test:",
      logger: logs.logger,
      hub: new EventEmitter(),
    });
    states = new Map();
    store = new MemoryInterviewerStore({ leaseTtlMs: LEASE_TTL_MS, states });
    roomStore = new MemoryRoomStore();
    instances = [];
    roomCode = (await roomStore.create("collaboration")).roomCode;
  });

  afterEach(async () => {
    await Promise.all(instances.map((instance) => instance.supervisor.close()));
    await bus.close();
    roomManager.resetRooms();
  });

  it("greets once, even when start is sent twice", async () => {
    const instance = launch();

    await enableInterviewer(instance, roomCode);
    await instance.supervisor.send(roomCode, { type: "interviewer_start" });
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(greetingsIn(instance.emitted)).toHaveLength(1);
    expect(instance.supervisor.isRunning(roomCode)).toBe(true);
  });

  it("replies to a user message and to a failed run", async () => {
    const agent = fakeAgentConfig();
    const instance = launch(agent);
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));

    await instance.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "I'll use a hash map.",
    });
    await vi.waitFor(() => expect(repliesIn(instance)).toEqual(["approach_reply"]));
    await instance.supervisor.send(roomCode, { type: "execution_result", result: failedRun });

    await vi.waitFor(() =>
      expect(repliesIn(instance)).toEqual(["approach_reply", "execution_failed"]),
    );
    expect(agent.complete).toHaveBeenCalledTimes(2);
  });

  it("ends the session once on End and starts a new one after a problem switch", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    const instance = launch(fakeAgentConfig({ complete }));
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(1));

    await instance.supervisor.send(roomCode, { type: "interviewer_end" });
    await instance.supervisor.send(roomCode, { type: "interviewer_end" });

    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));
    expect(payloadsOf(instance.emitted, SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(states.has(roomCode)).toBe(false);
    await expect(store.acquireLease(roomCode, "probe")).resolves.toBe(true);
    await store.releaseLease(roomCode, "probe");

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(greetingsIn(instance.emitted)).toHaveLength(1);
    await roomStore.update(roomCode, (room) => {
      room.problemId = OTHER_PROBLEM_ID;
    });
    await vi.waitFor(() => expect(greetingsIn(instance.emitted)).toHaveLength(2));
  });

  it("stops the runner and deletes its state when the interviewer is turned off", async () => {
    const instance = launch();
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(states.has(roomCode)).toBe(true));

    await roomStore.update(roomCode, disableInterviewerOn);
    await instance.supervisor.send(roomCode, { type: "interviewer_stop" });

    await vi.waitFor(() => expect(instance.supervisor.isRunning(roomCode)).toBe(false));
    expect(states.has(roomCode)).toBe(false);
  });

  it("keeps the state on shutdown, so the next runner resumes without a greeting", async () => {
    const first = launch();
    await enableInterviewer(first, roomCode);
    await first.supervisor.send(roomCode, { type: "interviewer_user_message", text: "Hash map." });
    await vi.waitFor(() =>
      expect(payloadsOf(first.emitted, SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(3),
    );
    await first.supervisor.close();

    const next = launch();

    await vi.waitFor(() => expect(next.supervisor.isRunning(roomCode)).toBe(true));
    const [state] = await vi.waitFor(() => {
      const announced = payloadsOf<{ transcript: unknown[] }>(
        next.emitted,
        SocketEvents.INTERVIEWER_STATE,
      );
      expect(announced.length).toBeGreaterThan(0);
      return announced;
    });
    expect(state?.transcript).toHaveLength(3);
    expect(greetingsIn(next.emitted)).toHaveLength(0);
  });

  it("deletes the state and lease when the room is destroyed", async () => {
    const instance = launch();
    await enableInterviewer(instance, roomCode);
    await vi.waitFor(() => expect(states.has(roomCode)).toBe(true));

    await instance.supervisor.destroyInterviewer(roomCode);

    expect(instance.supervisor.isRunning(roomCode)).toBe(false);
    expect(states.has(roomCode)).toBe(false);
    await expect(store.acquireLease(roomCode, "probe")).resolves.toBe(true);
  });

  it("turns the interviewer off with an error when the stored state is invalid", async () => {
    const instance = launch();
    states.set(roomCode, "{not json");
    await enableInterviewer(instance, roomCode);

    await vi.waitFor(() =>
      expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1),
    );
    const room = await roomStore.get(roomCode);
    expect(room?.interviewerEnabled).toBe(false);
    expect(states.has(roomCode)).toBe(false);
    expect(payloadsOf(instance.emitted, SocketEvents.ROOM_SYNC)).toHaveLength(1);
    expect(logs.byEvent("interviewer_state_invalid")).toHaveLength(1);
  });

  it("never logs message text", async () => {
    const instance = launch(fakeAgentConfig({ complete: vi.fn().mockResolvedValue(askResponse) }));
    await enableInterviewer(instance, roomCode);
    await instance.supervisor.send(roomCode, {
      type: "interviewer_user_message",
      text: "my secret approach",
    });
    await vi.waitFor(() =>
      expect(payloadsOf(instance.emitted, SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(3),
    );

    expect(logs.text()).not.toContain("my secret approach");
    expect(logs.text()).not.toContain("complexity of that loop");
  });
});

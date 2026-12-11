import type { ExecutionResult, InterviewerMessage } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { expect, vi } from "vitest";
import * as Y from "yjs";
import type { RoomBus } from "../../../lib/roomBus.js";
import type { RoomStore } from "../../../models/RoomStore.js";
import type { AgentConfig } from "../agentDeps.js";
import { InterviewerSupervisor } from "../InterviewerSupervisor.js";
import { enableInterviewerOn } from "../interviewerRoom.js";
import type { InterviewerStore } from "../interviewerStore.js";
import { askResponse, PROBLEM_ID, problem } from "./interviewerFixtures.js";

export interface Emitted {
  room: string;
  event: string;
  payload: unknown;
}

/** Socket.io stand-in that records every room emit of one instance, local or not. */
export function recordingIo(): { io: Pick<Server, "to" | "local">; emitted: Emitted[] } {
  const emitted: Emitted[] = [];
  const to = (room: string) => ({
    emit: (event: string, payload: unknown) => {
      emitted.push({ room, event, payload });
      return true;
    },
  });
  const io = { to, local: { to } } as unknown as Pick<Server, "to" | "local">;
  return { io, emitted };
}

export function payloadsOf<T = unknown>(emitted: Emitted[], event: string): T[] {
  return emitted.filter((entry) => entry.event === event).map((entry) => entry.payload as T);
}

export function greetingsIn(emitted: Emitted[]): InterviewerMessage[] {
  return payloadsOf<InterviewerMessage>(emitted, SocketEvents.INTERVIEWER_MESSAGE).filter(
    (message) => message.trigger === "session_start",
  );
}

/** Triggers of the interviewer's replies, in order, without the greeting. */
export function repliesIn(source: { emitted: Emitted[] }): string[] {
  return payloadsOf<InterviewerMessage>(source.emitted, SocketEvents.INTERVIEWER_MESSAGE)
    .filter((message) => message.role === "interviewer" && message.trigger !== "session_start")
    .map((message) => message.trigger ?? "none");
}

export const failedRun: ExecutionResult = {
  type: "run",
  passed: 1,
  total: 3,
  cases: [],
  userStdout: "",
};

/** Agent settings with a fake LLM; the doc is shared, like the room's real Yjs doc. */
export function fakeAgentConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  const doc = new Y.Doc();
  return {
    retainDoc: async () => ({ doc, release: () => undefined }),
    findProblem: vi.fn().mockResolvedValue(problem),
    complete: vi.fn().mockResolvedValue(askResponse),
    reserveLLMCall: vi.fn().mockResolvedValue(true),
    evaluationIntervalMs: 60_000,
    ...overrides,
  };
}

export interface InstanceOptions {
  bus: RoomBus;
  roomStore: RoomStore;
  store: InterviewerStore;
  logger: Logger;
  agent: AgentConfig;
  local: Set<string>;
  renewIntervalMs: number;
  sweepIntervalMs: number;
}

export interface TestInstance {
  supervisor: InterviewerSupervisor;
  emitted: Emitted[];
  local: Set<string>;
  roomStore: RoomStore;
  /** Sweeps started so far. */
  sweeps(): number;
}

export function startInstance(options: InstanceOptions): TestInstance {
  const { io, emitted } = recordingIo();
  let sweeps = 0;
  const supervisor = new InterviewerSupervisor({
    bus: options.bus,
    roomStore: options.roomStore,
    store: options.store,
    io,
    logger: options.logger,
    agent: options.agent,
    localRoomCodes: () => {
      sweeps += 1;
      return options.local;
    },
    renewIntervalMs: options.renewIntervalMs,
    sweepIntervalMs: options.sweepIntervalMs,
  });
  supervisor.start();
  return {
    supervisor,
    emitted,
    local: options.local,
    roomStore: options.roomStore,
    sweeps: () => sweeps,
  };
}

/**
 * Waits until each instance started `count` more sweeps. A sweep starts only after the one
 * before it ended, so all but the last ran in full after this call.
 */
export async function waitForSweeps(
  instances: TestInstance[],
  options: { count?: number; timeoutMs?: number } = {},
): Promise<void> {
  const count = options.count ?? 2;
  const starts = instances.map((instance) => instance.sweeps());
  await vi.waitFor(
    () => {
      for (const [index, instance] of instances.entries()) {
        expect(instance.sweeps()).toBeGreaterThanOrEqual((starts[index] ?? 0) + count);
      }
    },
    { timeout: options.timeoutMs ?? 2_000 },
  );
}

/** The store with some methods replaced, to make one call fail or wait. */
export function overriding(
  store: InterviewerStore,
  overrides: Partial<InterviewerStore>,
): InterviewerStore {
  return new Proxy(store, {
    get(target, key, receiver) {
      if (key in overrides) return overrides[key as keyof InterviewerStore];
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A clock that moves only when a test moves it. */
export function manualClock(startMs = 1_000_000): { now: () => number; advance(ms: number): void } {
  let nowMs = startMs;
  return {
    now: () => nowMs,
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

/** What the toggle handler does: turn the interviewer on, then tell the instances. */
export async function enableInterviewer(instance: TestInstance, roomCode: string): Promise<void> {
  await instance.roomStore.update(roomCode, (room) => {
    room.problemId = PROBLEM_ID;
    return enableInterviewerOn(room, crypto.randomUUID());
  });
  await instance.supervisor.send(roomCode, { type: "interviewer_start" });
}

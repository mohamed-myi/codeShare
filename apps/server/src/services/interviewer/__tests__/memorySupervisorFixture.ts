import { EventEmitter } from "node:events";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import { createRoomBus, type RoomBus } from "../../../lib/roomBus.js";
import { MemoryRoomStore } from "../../../models/MemoryRoomStore.js";
import { roomManager } from "../../../models/RoomManager.js";
import type { AgentConfig } from "../agentDeps.js";
import { type InterviewerStore, MemoryInterviewerStore } from "../interviewerStore.js";
import {
  fakeAgentConfig,
  manualClock,
  startInstance,
  type TestInstance,
} from "./supervisorHarness.js";

export const LEASE_TTL_MS = 1_000;

export interface LaunchOptions {
  agent?: Partial<AgentConfig>;
  store?: InterviewerStore;
}

export interface MemoryCluster {
  logs: CapturedLogs;
  bus: RoomBus;
  states: Map<string, string>;
  store: MemoryInterviewerStore;
  roomStore: MemoryRoomStore;
  roomCode: string;
  clock: ReturnType<typeof manualClock>;
  /** Starts an instance with sockets in the room; the clock drives its leases and its agent. */
  launch(options?: LaunchOptions): TestInstance;
  close(): Promise<void>;
}

/** Instances that share 1 in-process bus, room store and interviewer store. */
export async function openMemoryCluster(): Promise<MemoryCluster> {
  const logs = createCapturingLogger();
  const bus = createRoomBus({
    kind: "memory",
    keyPrefix: "test:",
    logger: logs.logger,
    hub: new EventEmitter(),
  });
  const clock = manualClock();
  const states = new Map<string, string>();
  const store = new MemoryInterviewerStore({ leaseTtlMs: LEASE_TTL_MS, now: clock.now, states });
  const roomStore = new MemoryRoomStore();
  const roomCode = (await roomStore.create("collaboration")).roomCode;
  const instances: TestInstance[] = [];
  const launch = (options: LaunchOptions = {}): TestInstance => {
    const instance = startInstance({
      bus,
      roomStore,
      store: options.store ?? store,
      logger: logs.logger,
      agent: fakeAgentConfig({ now: clock.now, ...options.agent }),
      local: new Set([roomCode]),
      renewIntervalMs: 200,
      sweepIntervalMs: 50,
    });
    instances.push(instance);
    return instance;
  };
  const close = async (): Promise<void> => {
    await Promise.all(instances.map((instance) => instance.supervisor.close()));
    await bus.close();
    roomManager.resetRooms();
  };
  return { logs, bus, states, store, roomStore, roomCode, clock, launch, close };
}

/** The scorecard step of the stored state, or undefined without one. */
export function storedStepOf(cluster: MemoryCluster): string | undefined {
  const raw = cluster.states.get(cluster.roomCode);
  return raw === undefined
    ? undefined
    : (JSON.parse(raw) as { scorecard: { step: string } }).scorecard.step;
}

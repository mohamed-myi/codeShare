import type { Logger } from "pino";
import {
  connectTestClients,
  makeRedisRoomStore,
} from "../../../__tests__/helpers/redisRoomStoreFixtures.js";
import type { RedisClients } from "../../../lib/redis/clients.js";
import { createRoomBus, type RoomBus } from "../../../lib/roomBus.js";
import type { RedisRoomStore } from "../../../models/RedisRoomStore.js";
import type { AgentConfig } from "../agentDeps.js";
import { enableInterviewerOn } from "../interviewerRoom.js";
import {
  createRedisInterviewerStore,
  interviewerLeaseKey,
  interviewerStateKey,
} from "../redisInterviewerStore.js";
import { PROBLEM_ID } from "./interviewerFixtures.js";
import { type Emitted, startInstance, type TestInstance } from "./supervisorHarness.js";

export const LEASE_TTL_MS = 400;
export const RENEW_INTERVAL_MS = 100;
export const SWEEP_INTERVAL_MS = 50;
export const COMMAND_TIMEOUT_MS = 1_000;

export interface RedisInstance extends TestInstance {
  clients: RedisClients;
  bus: RoomBus;
  roomStore: RedisRoomStore;
  close(): Promise<void>;
}

export interface OpenInstanceOptions {
  url: string;
  keyPrefix: string;
  logger: Logger;
  agent: AgentConfig;
  local?: string[];
  leaseTtlMs?: number;
  renewIntervalMs?: number;
  sweepIntervalMs?: number;
}

/** One server instance's worth of wiring, with its own Redis client pair. */
export async function openInstance(options: OpenInstanceOptions): Promise<RedisInstance> {
  const clients = await connectTestClients(options.url, { commandTimeoutMs: COMMAND_TIMEOUT_MS });
  const { keyPrefix, logger } = options;
  const bus = createRoomBus({ kind: "redis", clients, keyPrefix, logger });
  const roomStore = makeRedisRoomStore(clients, { keyPrefix });
  const store = createRedisInterviewerStore({
    client: clients.command,
    commandTimeoutMs: COMMAND_TIMEOUT_MS,
    keyPrefix,
    leaseTtlMs: options.leaseTtlMs ?? LEASE_TTL_MS,
    stateTtlMs: 60_000,
  });
  const instance = startInstance({
    bus,
    roomStore,
    store,
    logger,
    agent: options.agent,
    local: new Set(options.local ?? []),
    renewIntervalMs: options.renewIntervalMs ?? RENEW_INTERVAL_MS,
    sweepIntervalMs: options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
  });
  return {
    ...instance,
    clients,
    bus,
    roomStore,
    close: async () => {
      await instance.supervisor.close();
      await bus.close();
      await clients.close();
    },
  };
}

/** Creates a room with a problem and the interviewer turned on, as the toggle handler would. */
export async function createInterviewRoom(roomStore: RedisRoomStore): Promise<string> {
  const room = await roomStore.create("collaboration");
  await roomStore.update(room.roomCode, (stored) => {
    stored.problemId = PROBLEM_ID;
    enableInterviewerOn(stored, "session-1");
  });
  return room.roomCode;
}

export function allEmitted(...instances: TestInstance[]): Emitted[] {
  return instances.flatMap((instance) => instance.emitted);
}

export async function interviewerKeysExist(
  clients: RedisClients,
  keyPrefix: string,
  roomCode: string,
): Promise<number> {
  return clients.command.exists([
    interviewerStateKey(keyPrefix, roomCode),
    interviewerLeaseKey(keyPrefix, roomCode),
  ]);
}

/** The scorecard step of the room's stored state, or undefined without one. */
export async function storedStepOf(
  instance: RedisInstance,
  keyPrefix: string,
  roomCode: string,
): Promise<string | undefined> {
  const raw = await instance.clients.command.get(interviewerStateKey(keyPrefix, roomCode));
  return raw === null
    ? undefined
    : (JSON.parse(raw) as { scorecard: { step: string } }).scorecard.step;
}

/** The 1 instance that runs the room; throws unless exactly 1 does. */
export function holderOf(roomCode: string, ...instances: RedisInstance[]): RedisInstance {
  const running = instances.filter((instance) => instance.supervisor.isRunning(roomCode));
  if (running.length !== 1) throw new Error(`expected 1 runner, found ${running.length}`);
  return running[0] as RedisInstance;
}

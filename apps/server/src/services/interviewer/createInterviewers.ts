import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { RoomStoreKind } from "../../lib/deadlines/createDeadlineScheduler.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { AgentConfig } from "./agentDeps.js";
import { InterviewerSupervisor } from "./InterviewerSupervisor.js";
import { type InterviewerStore, MemoryInterviewerStore } from "./interviewerStore.js";
import { createRedisInterviewerStore } from "./redisInterviewerStore.js";

/** Renewed every 5s, so 2 missed renewals still keep it. */
export const INTERVIEWER_LEASE_TTL_MS = 15_000;

/** Where the interviewer keeps its state and lease, and how its events reach the runner. */
export interface InterviewerBackend {
  bus: Pick<RoomBus, "publish" | "subscribe">;
  store: InterviewerStore;
}

export interface InterviewerBackendConfig {
  // Not STATE_STORE: memory rooms live in 1 process, so their interviewer does too.
  roomStoreKind: RoomStoreKind;
}

export interface InterviewerBackendDeps {
  logger: Logger;
  /** Required for a Redis room store. */
  redis?: {
    client: RedisCommandClient;
    commandTimeoutMs: number;
    keyPrefix: string;
    /** Same backstop as a room's key; the runner refreshes it while it runs. */
    stateTtlMs: number;
    bus: RoomBus;
  };
}

export function createInterviewerBackend(
  config: InterviewerBackendConfig,
  deps: InterviewerBackendDeps,
): InterviewerBackend {
  if (config.roomStoreKind === "memory") {
    return {
      bus: createRoomBus({ kind: "memory", keyPrefix: "", logger: deps.logger }),
      store: new MemoryInterviewerStore({ leaseTtlMs: INTERVIEWER_LEASE_TTL_MS }),
    };
  }
  if (!deps.redis) {
    throw new Error("A Redis room store needs Redis clients and a room bus for the interviewer");
  }
  const { bus, ...redis } = deps.redis;
  return {
    bus,
    store: createRedisInterviewerStore({ ...redis, leaseTtlMs: INTERVIEWER_LEASE_TTL_MS }),
  };
}

export interface CreateInterviewersOptions {
  io: Server;
  logger: Logger;
  roomStore: RoomStore;
  /** Undefined when the interviewer is off on this server. */
  agent?: AgentConfig;
  /** Defaults to the memory backend, for a memory room store. */
  backend?: InterviewerBackend;
}

/** The instance's interviewer supervisor, already sweeping; undefined when it can't run. */
export function createInterviewers(
  options: CreateInterviewersOptions,
): InterviewerSupervisor | undefined {
  const { io, logger, agent } = options;
  if (!agent) return undefined;
  const backend =
    options.backend ?? createInterviewerBackend({ roomStoreKind: "memory" }, { logger });
  const supervisor = new InterviewerSupervisor({
    ...backend,
    roomStore: options.roomStore,
    io,
    logger,
    agent,
    // Holds socket ids too; the supervisor keeps only room codes.
    localRoomCodes: () => io.of("/").adapter.rooms.keys(),
  });
  supervisor.start();
  return supervisor;
}

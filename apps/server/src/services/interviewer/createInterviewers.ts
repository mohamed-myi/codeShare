import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { RoomStoreKind } from "../../lib/deadlines/createDeadlineScheduler.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import type { RoomDestroySource } from "../../lib/roomClosures.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { LapseListener } from "../../models/redisRoomStore/instanceHeartbeat.js";
import type { AgentConfig } from "./agentDeps.js";
import { InterviewerSupervisor } from "./InterviewerSupervisor.js";
import { type InterviewerStore, MemoryInterviewerStore } from "./interviewerStore.js";
import { createRedisInterviewerStore } from "./redisInterviewerStore.js";

/** Runners renew and instances sweep at a third of it, so 2 missed renewals keep it. */
export const INTERVIEWER_LEASE_TTL_MS = 15_000;

/** Where the interviewer keeps its state and lease, and how its events reach the runner. */
export interface InterviewerBackend {
  bus: Pick<RoomBus, "publish" | "subscribe">;
  store: InterviewerStore;
  leaseTtlMs: number;
}

export interface InterviewerBackendConfig {
  // Not STATE_STORE: memory rooms live in 1 process, so their interviewer does too.
  roomStoreKind: RoomStoreKind;
}

export interface InterviewerBackendDeps {
  logger: Logger;
  /** The room bus, of the same kind as the room store. */
  bus: Pick<RoomBus, "publish" | "subscribe">;
  /** Default INTERVIEWER_LEASE_TTL_MS. Tests shorten it so a takeover is quick. */
  leaseTtlMs?: number;
  /** Required for a Redis room store. */
  redis?: {
    client: RedisCommandClient;
    commandTimeoutMs: number;
    keyPrefix: string;
    /** Same backstop as a room's key; the runner refreshes it while it runs. */
    stateTtlMs: number;
  };
}

export function createInterviewerBackend(
  config: InterviewerBackendConfig,
  deps: InterviewerBackendDeps,
): InterviewerBackend {
  const { bus } = deps;
  const leaseTtlMs = deps.leaseTtlMs ?? INTERVIEWER_LEASE_TTL_MS;
  if (config.roomStoreKind === "memory") {
    return { bus, store: new MemoryInterviewerStore({ leaseTtlMs }), leaseTtlMs };
  }
  if (!deps.redis) {
    throw new Error("A Redis room store needs Redis clients for the interviewer");
  }
  return { bus, store: createRedisInterviewerStore({ ...deps.redis, leaseTtlMs }), leaseTtlMs };
}

export interface CreateInterviewersOptions {
  io: Server;
  logger: Logger;
  roomStore: RoomStore;
  /** Undefined when the interviewer is off on this server. */
  agent?: AgentConfig;
  /** Defaults to the memory backend, for a memory room store. */
  backend?: InterviewerBackend;
  rooms?: InterviewerRoomEvents;
}

/** Room events from the room runtime that the supervisor acts on. */
export interface InterviewerRoomEvents {
  /** Every instance: stops the runner here. */
  onRoomDestroy?: RoomDestroySource;
  /** Only the instance that removed the room: deletes the state and lease once. */
  onRoomRemovedHere?: RoomDestroySource;
  /** This instance lost Redis for a TTL or more: runners re-check their leases. */
  onHeartbeatLapse?: (listener: LapseListener) => () => void;
}

/** The instance's interviewer supervisor, already sweeping; undefined when it can't run. */
export function createInterviewers(
  options: CreateInterviewersOptions,
): InterviewerSupervisor | undefined {
  const { io, logger, agent } = options;
  if (!agent) return undefined;
  const backend = options.backend ?? memoryBackend(logger);
  const supervisor = new InterviewerSupervisor({
    bus: backend.bus,
    store: backend.store,
    renewIntervalMs: backend.leaseTtlMs / 3,
    sweepIntervalMs: backend.leaseTtlMs / 3,
    roomStore: options.roomStore,
    io,
    logger,
    agent,
    // Holds socket ids too; the supervisor keeps only room codes.
    localRoomCodes: () => io.of("/").adapter.rooms.keys(),
  });
  options.rooms?.onRoomDestroy?.((roomCode) => void supervisor.forgetRoom(roomCode));
  options.rooms?.onRoomRemovedHere?.((roomCode) => void supervisor.destroyInterviewer(roomCode));
  options.rooms?.onHeartbeatLapse?.(() => void supervisor.recheckLeases());
  supervisor.start();
  return supervisor;
}

function memoryBackend(logger: Logger): InterviewerBackend {
  const bus = createRoomBus({ kind: "memory", keyPrefix: "", logger });
  return createInterviewerBackend({ roomStoreKind: "memory" }, { logger, bus });
}

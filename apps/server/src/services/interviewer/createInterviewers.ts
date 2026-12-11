import type { Logger } from "pino";
import type { Server } from "socket.io";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { AgentConfig } from "./agentDeps.js";
import { InterviewerSupervisor } from "./InterviewerSupervisor.js";
import { type InterviewerStore, MemoryInterviewerStore } from "./interviewerStore.js";

/** Renewed every 5s, so 2 missed renewals still keep it. */
export const INTERVIEWER_LEASE_TTL_MS = 15_000;

export interface CreateInterviewersOptions {
  io: Server;
  logger: Logger;
  roomStore: RoomStore;
  /** Undefined when the interviewer is off on this server. */
  agent?: AgentConfig;
  /** Defaults to an in-process bus, for STATE_STORE=memory. */
  bus?: RoomBus;
  /** Defaults to an in-process store, for STATE_STORE=memory. */
  store?: InterviewerStore;
}

/** The instance's interviewer supervisor, already sweeping; undefined when it can't run. */
export function createInterviewers(
  options: CreateInterviewersOptions,
): InterviewerSupervisor | undefined {
  const { io, logger, agent } = options;
  if (!agent) return undefined;
  const supervisor = new InterviewerSupervisor({
    bus: options.bus ?? createRoomBus({ kind: "memory", keyPrefix: "", logger }),
    roomStore: options.roomStore,
    store: options.store ?? new MemoryInterviewerStore({ leaseTtlMs: INTERVIEWER_LEASE_TTL_MS }),
    io,
    logger,
    agent,
    // Holds socket ids too; the supervisor keeps only room codes.
    localRoomCodes: () => io.of("/").adapter.rooms.keys(),
  });
  supervisor.start();
  return supervisor;
}

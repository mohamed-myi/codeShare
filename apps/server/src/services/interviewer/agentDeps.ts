import type { InterviewerMessage, Problem } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { OpenAICompleteOptions, OpenAIMessage } from "../../clients/OpenAIClient.js";
import type { OperationLimiter } from "../../lib/operationLimiter.js";
import type { Room } from "../../models/Room.js";
import type { DocLease } from "../../ws/roomDocs.js";
import type { AgentSnapshot } from "./interviewerState.js";
import type { TriggerConfig } from "./triggerEngine.js";

/** An event name and payload for the room. */
export type Emission = [event: string, payload: unknown];

/** The agent's room, read and changed only through the room store. */
export interface AgentRoomAccess {
  /** Undefined when the room is gone or the agent's session no longer runs. */
  get(): Promise<Room | undefined>;
  update<T>(mutate: (room: Room) => T): Promise<T | undefined>;
}

/** What the runner gives the agent so a runner that lost its lease stays silent. */
export interface AgentDurability {
  /** Saves the snapshot under the lease. False means nothing may be emitted. */
  persist(snapshot: AgentSnapshot): Promise<boolean>;
  /** Checks the lease before an LLM call; the token check on save is the real guard. */
  holdsLease(): Promise<boolean>;
  /** Called once the scorecard reached the room. */
  endSession(problemId: string): Promise<void>;
}

/** Settings shared by every agent an instance runs. */
export interface AgentConfig {
  /** Keeps the room's doc loaded on this instance while the agent observes it. */
  retainDoc: (roomCode: string) => Promise<DocLease>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  complete: (messages: OpenAIMessage[], options?: OpenAICompleteOptions) => Promise<string>;
  reserveLLMCall: () => Promise<boolean>;
  llmLimiter?: OperationLimiter;
  triggerConfig?: Partial<TriggerConfig>;
  evaluationIntervalMs?: number;
  maxScorecards?: number;
  now?: () => number;
}

export interface AgentDeps extends AgentConfig {
  io: Pick<Server, "to">;
  logger: Logger;
  /** The room as last read; the agent reads it again on each timed tick. */
  room: Room;
  rooms: AgentRoomAccess;
  durability: AgentDurability;
  /** The stored session to continue, after a takeover or a restart. */
  restored?: AgentSnapshot;
}

export function messageEmission(message: InterviewerMessage): Emission {
  return [SocketEvents.INTERVIEWER_MESSAGE, message];
}

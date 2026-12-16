import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import type { RoomEvent } from "../../lib/roomBus.js";
import type { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { AgentConfig, AgentDurability, AgentRoomAccess } from "./agentDeps.js";
import { InterviewerAgent } from "./InterviewerAgent.js";
import { activeSessionOf, endSessionOn } from "./interviewerRoom.js";
import {
  type AgentSnapshot,
  InterviewerStateInvalidError,
  type StoredInterviewerState,
} from "./interviewerState.js";
import type { InterviewerStore } from "./interviewerStore.js";

/**
 * - stopped: the interviewer was turned off or its session replaced; deletes state and lease.
 * - session_ended: the scorecard reached the room; keeps the state for the next session's
 *   transcript and releases the lease.
 * - room_gone: the room no longer exists; the destroy path deletes the keys.
 * - lease_lost: another runner holds the lease; writes nothing.
 * - unavailable: Redis failed; keeps the state for the next runner.
 * - shutdown: saves the state and releases the lease for another instance.
 * - invalid_state: the state can't be stored; the supervisor ends the interview.
 */
export type RunnerStopReason =
  | "stopped"
  | "session_ended"
  | "room_gone"
  | "lease_lost"
  | "unavailable"
  | "shutdown"
  | "invalid_state";

export interface RunnerOptions {
  roomCode: string;
  sessionId: string;
  token: string;
  /** The room as read before the lease was taken. */
  room: Room;
  restored: AgentSnapshot | null;
  store: InterviewerStore;
  roomStore: Pick<RoomStore, "get" | "update">;
  io: Pick<Server, "to">;
  logger: Logger;
  agent: AgentConfig;
  renewIntervalMs: number;
  onStopped: (runner: InterviewerRunner, reason: RunnerStopReason) => void;
}

/** Runs one room's agent while it holds the lease, and stops at the first sign it lost it. */
export class InterviewerRunner {
  readonly roomCode: string;
  readonly token: string;
  private readonly options: RunnerOptions;
  private readonly agent: InterviewerAgent;
  private renewTimer: NodeJS.Timeout | null = null;
  private renewing: Promise<void> | null = null;
  private ready: Promise<void> = Promise.resolve();
  private stopping: Promise<void> | null = null;

  constructor(options: RunnerOptions) {
    this.options = options;
    this.roomCode = options.roomCode;
    this.token = options.token;
    this.agent = new InterviewerAgent({
      ...options.agent,
      io: options.io,
      logger: options.logger,
      room: options.room,
      rooms: this.roomAccess(),
      durability: this.durability(),
      restored: options.restored ?? undefined,
    });
  }

  /** Resolves once the agent announced its state and ran its first tick. */
  start(): Promise<void> {
    this.renewTimer = setInterval(() => void this.renew(), this.options.renewIntervalMs);
    this.renewTimer.unref();
    this.ready = this.agent.start();
    return this.ready;
  }

  /** After this instance lost Redis for a while: renews now and holds events until it knows. */
  recheckLease(): Promise<void> {
    const check = this.renew();
    this.ready = this.ready.then(() => check);
    return check;
  }

  /** Hands a bus event to the agent once it is ready. */
  deliver(event: RoomEvent): void {
    if (this.stopping) return;
    void this.ready
      .then(() => this.dispatch(event))
      .catch((error: unknown) => this.logFailure("interviewer_event_failed", error));
  }

  stop(reason: RunnerStopReason): Promise<void> {
    this.stopping ??= this.finish(reason);
    return this.stopping;
  }

  private async dispatch(event: RoomEvent): Promise<void> {
    if (this.stopping) return;
    switch (event.type) {
      case "interviewer_start":
        if (await this.agent.refreshRoom()) await this.agent.announce();
        return;
      case "interviewer_stop":
        // A stop sent before the interviewer was turned on again must not stop the new session.
        await this.agent.refreshRoom();
        return;
      case "interviewer_user_message":
        await this.agent.handleUserMessage(event.text, event.authorName, event.socketId);
        return;
      case "interviewer_end":
        await this.agent.endInterview();
        return;
      case "execution_result":
        await this.agent.handleExecutionResult(event.result);
        return;
      case "custom_test_added":
        await this.agent.noteCustomTestAdded();
        return;
      case "interviewer_handover":
        return;
    }
  }

  /** Room reads that stop the runner once its session no longer runs. */
  private roomAccess(): AgentRoomAccess {
    const { roomStore, roomCode, sessionId } = this.options;
    return {
      get: async () => {
        const room = await roomStore.get(roomCode);
        if (activeSessionOf(room) === sessionId) return room;
        void this.stop(room ? "stopped" : "room_gone");
        return undefined;
      },
      update: (mutate) => roomStore.update(roomCode, mutate),
    };
  }

  private durability(): AgentDurability {
    return {
      persist: (snapshot) => this.save(snapshot),
      holdsLease: () => this.confirmLease(),
      endSession: (problemId) => this.endSession(problemId),
    };
  }

  /** False stops the runner, so work that checked the lease is left to the next runner. */
  private async confirmLease(): Promise<boolean> {
    if (this.stopping) return false;
    try {
      if (await this.options.store.holdsLease(this.roomCode, this.token)) return true;
      this.log("warn", "interviewer_lease_lost");
      void this.stop("lease_lost");
    } catch (error) {
      this.logFailure("interviewer_lease_check_failed", error);
      void this.stop("unavailable");
    }
    return false;
  }

  private async save(snapshot: AgentSnapshot): Promise<boolean> {
    if (this.stopping) return false;
    try {
      if (await this.options.store.save(this.roomCode, this.token, this.stored(snapshot))) {
        return true;
      }
      this.log("warn", "interviewer_state_write_rejected");
      void this.stop("lease_lost");
    } catch (error) {
      const reason =
        error instanceof InterviewerStateInvalidError ? "invalid_state" : "unavailable";
      this.logFailure("interviewer_state_write_failed", error);
      void this.stop(reason);
    }
    return false;
  }

  private async endSession(problemId: string): Promise<void> {
    const { roomStore, sessionId } = this.options;
    try {
      const sync = await roomStore.update(this.roomCode, (room) =>
        endSessionOn(room, { sessionId, problemId }),
      );
      // Clients that joined during the scorecard learn it's over.
      if (sync) this.options.io.to(this.roomCode).emit(SocketEvents.ROOM_SYNC, sync);
      await this.stop("session_ended");
    } catch (error) {
      this.logFailure("interviewer_session_end_failed", error);
      await this.stop("unavailable");
    }
  }

  /** Joins a renewal already under way, so a re-check waits for its answer. */
  private renew(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    this.renewing ??= this.renewOnce().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  private async renewOnce(): Promise<void> {
    try {
      if (!(await this.options.store.renewLease(this.roomCode, this.token))) {
        this.log("warn", "interviewer_lease_lost");
        await this.stop("lease_lost");
        return;
      }
      await this.agent.flush();
    } catch (error) {
      this.logFailure("interviewer_lease_renew_failed", error);
      await this.stop("unavailable");
    }
  }

  private async finish(reason: RunnerStopReason): Promise<void> {
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.agent.destroy();
    this.log("info", "interviewer_runner_stopped", { reason });
    try {
      await this.cleanUp(reason);
    } catch (error) {
      this.logFailure("interviewer_runner_cleanup_failed", error);
    }
    // After cleanup, so a takeover that follows finds the lease free.
    this.options.onStopped(this, reason);
  }

  private async cleanUp(reason: RunnerStopReason): Promise<void> {
    const { store } = this.options;
    if (reason === "stopped") {
      await store.end(this.roomCode, this.token);
    } else if (reason === "session_ended") {
      await store.releaseLease(this.roomCode, this.token);
    } else if (reason === "shutdown") {
      await store.save(this.roomCode, this.token, this.stored(this.agent.snapshot()));
      await store.releaseLease(this.roomCode, this.token);
    } else if (reason === "unavailable") {
      // The lease may still be renewed in Redis; a release by token frees it once Redis answers.
      await store.releaseLease(this.roomCode, this.token);
    }
  }

  private stored(snapshot: AgentSnapshot): StoredInterviewerState {
    return { ...snapshot, sessionId: this.options.sessionId };
  }

  private log(level: "info" | "warn", event: string, fields: Record<string, unknown> = {}): void {
    this.options.logger[level]({ event, ...roomCodeLogFields(this.roomCode), ...fields });
  }

  private logFailure(event: string, error: unknown): void {
    this.options.logger.warn(
      { event, ...roomCodeLogFields(this.roomCode), ...redisErrorLogFields(error) },
      "Interviewer runner step failed",
    );
  }
}

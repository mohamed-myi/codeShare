import { randomUUID } from "node:crypto";
import { roomCodeSchema, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import type { RoomBus, RoomEvent } from "../../lib/roomBus.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { AgentConfig } from "./agentDeps.js";
import { sessionToRun } from "./agentSession.js";
import { InterviewerRunner, type RunnerStopReason } from "./InterviewerRunner.js";
import {
  activeSessionOf,
  canStartNextSession,
  disabledStatePayload,
  disableInterviewerOn,
  startNextSessionOn,
} from "./interviewerRoom.js";
import { InterviewerStateInvalidError } from "./interviewerState.js";
import type { InterviewerStore } from "./interviewerStore.js";
import { OutageNotices } from "./outageNotices.js";
import { RoomLocks } from "./roomLocks.js";
import { RoomWatches } from "./roomWatches.js";

const INTERVIEWER_RESET = "The AI interviewer stopped after an error. Turn it on again to restart.";

const DEFAULT_RENEW_INTERVAL_MS = 5_000;
const DEFAULT_SWEEP_INTERVAL_MS = 5_000;

export interface InterviewerSupervisorOptions {
  bus: Pick<RoomBus, "publish" | "subscribe">;
  roomStore: Pick<RoomStore, "get" | "update">;
  store: InterviewerStore;
  io: Pick<Server, "to" | "local">;
  logger: Logger;
  agent: AgentConfig;
  /** Rooms with sockets on this instance; other entries are ignored. */
  localRoomCodes: () => Iterable<string>;
  /** Keep it well inside the store's lease TTL. */
  renewIntervalMs?: number;
  sweepIntervalMs?: number;
}

export interface RoomFootprint {
  runner: boolean;
  lock: boolean;
  watch: boolean;
  notice: boolean;
}

/** Events the runner handles; start and handover only make an instance take over. */
function isForAgent(event: RoomEvent): boolean {
  return event.type !== "interviewer_start" && event.type !== "interviewer_handover";
}

/**
 * Keeps 1 interviewer runner per room across instances. Handlers only `send` events; the
 * instance holding the room's lease runs the agent, and any instance with sockets in the
 * room takes a free lease over, on a bus event or on its sweep.
 */
export class InterviewerSupervisor {
  private readonly options: InterviewerSupervisorOptions;
  private readonly runners = new Map<string, InterviewerRunner>();
  private readonly watches: RoomWatches;
  // 1 instance starts at most 1 runner per room.
  private readonly locks = new RoomLocks();
  private readonly notices: OutageNotices;
  private sweepTimer: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private isClosed = false;

  constructor(options: InterviewerSupervisorOptions) {
    this.options = options;
    this.notices = new OutageNotices({ io: options.io, logger: options.logger });
    this.watches = new RoomWatches(options.bus, (roomCode, event) =>
      this.onBusEvent(roomCode, event),
    );
  }

  start(): void {
    if (this.sweepTimer || this.isClosed) return;
    const intervalMs = this.options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
    this.sweepTimer = setInterval(() => void this.reconcile(), intervalMs);
    this.sweepTimer.unref();
  }

  isRunning(roomCode: string): boolean {
    return this.runners.has(roomCode);
  }

  /** Publishes an event for the room's runner. False when it couldn't be sent. */
  async send(roomCode: string, event: RoomEvent): Promise<boolean> {
    if (this.isClosed) return false;
    // Watching first, so this instance can take over on its own event.
    await this.watches.watch(roomCode).catch(() => undefined);
    return this.options.bus.publish(roomCode, event);
  }

  /** Room destroyed: stops its runner anywhere and deletes its state and lease. */
  async destroyInterviewer(roomCode: string): Promise<void> {
    if (this.isClosed) return;
    // After any takeover already under way, so it can't start a runner or a watch again.
    await this.locks.run(roomCode, async () => {
      await this.runners.get(roomCode)?.stop("room_gone");
      await this.options.store.destroy(roomCode).catch((error: unknown) => {
        this.warn("interviewer_destroy_failed", roomCode, error);
      });
      await this.options.bus.publish(roomCode, { type: "interviewer_stop" });
      await this.watches.unwatch(roomCode);
      this.notices.forget(roomCode);
    });
  }

  /** What this instance still keeps for the room; all false once it is forgotten. */
  footprint(roomCode: string): RoomFootprint {
    return {
      runner: this.runners.has(roomCode),
      lock: this.locks.has(roomCode),
      watch: this.watches.roomCodes().includes(roomCode),
      notice: this.notices.knows(roomCode),
    };
  }

  /** Saves every runner's state and frees its lease, so other instances take over at once. */
  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    const runners = [...this.runners.values()];
    await Promise.all(runners.map((runner) => runner.stop("shutdown")));
    await Promise.all(
      runners.map((runner) =>
        this.options.bus.publish(runner.roomCode, { type: "interviewer_handover" }),
      ),
    );
    await Promise.all(this.watches.roomCodes().map((code) => this.watches.unwatch(code)));
  }

  /** One sweep: takes over free leases of local rooms and stops watching rooms that left. */
  async reconcile(): Promise<void> {
    if (this.isSweeping || this.isClosed) return;
    this.isSweeping = true;
    try {
      const local = new Set(
        [...this.options.localRoomCodes()].filter((code) => roomCodeSchema.safeParse(code).success),
      );
      const idle = [...local].filter((code) => !this.runners.has(code));
      await Promise.all(idle.map((code) => this.takeOver(code)));
      const gone = this.watches
        .roomCodes()
        .filter((code) => !local.has(code) && !this.runners.has(code));
      await Promise.all(gone.map((code) => this.watches.unwatch(code)));
      this.notices.forgetExcept(new Set([...local, ...this.runners.keys()]));
    } finally {
      this.isSweeping = false;
    }
  }

  private onBusEvent(roomCode: string, event: RoomEvent): void {
    if (this.isClosed) return;
    const runner = this.runners.get(roomCode);
    if (runner) {
      runner.deliver(event);
      return;
    }
    if (event.type === "interviewer_stop") return;
    void this.takeOver(roomCode).then((started) => {
      if (started && isForAgent(event)) started.deliver(event);
    });
  }

  /** Never rejects: a failure is logged once per room until a takeover works again. */
  private takeOver(roomCode: string): Promise<InterviewerRunner | null> {
    return this.locks.run(roomCode, () => this.tryTakeOver(roomCode));
  }

  private async tryTakeOver(roomCode: string): Promise<InterviewerRunner | null> {
    const existing = this.runners.get(roomCode);
    if (existing || this.isClosed) return existing ?? null;
    const token = randomUUID();
    let mayHoldLease = false;
    try {
      const sessionId = await this.activeSession(roomCode);
      this.notices.sawRoom(roomCode, sessionId !== null);
      if (!sessionId) return null;
      await this.watches.watch(roomCode);
      mayHoldLease = true;
      // Not after a lone acquire: a load that then fails would tell the room again each sweep.
      const runner = (await this.options.store.acquireLease(roomCode, token))
        ? await this.launch(roomCode, sessionId, token)
        : null;
      this.notices.recovered(roomCode);
      return runner;
    } catch (error) {
      // A late acquire may still land; the release by token frees it once Redis answers.
      if (mayHoldLease) {
        void this.options.store.releaseLease(roomCode, token).catch(() => undefined);
      }
      this.notices.failed(roomCode, error);
      return null;
    }
  }

  /** The session to run, starting the next one when the room moved to another problem. */
  private async activeSession(roomCode: string): Promise<string | null> {
    const room = await this.options.roomStore.get(roomCode);
    if (!room) return null;
    const running = activeSessionOf(room);
    if (running || !canStartNextSession(room)) return running;
    const sessionId = randomUUID();
    const started = await this.options.roomStore.update(roomCode, (stored) =>
      startNextSessionOn(stored, sessionId),
    );
    return started ?? null;
  }

  private async launch(
    roomCode: string,
    sessionId: string,
    token: string,
  ): Promise<InterviewerRunner | null> {
    const { store, roomStore } = this.options;
    // Read again under the lease: the session may have ended before the lease was taken.
    const room = await roomStore.get(roomCode);
    if (!room || activeSessionOf(room) !== sessionId || this.isClosed) {
      await store.releaseLease(roomCode, token);
      return null;
    }
    let stored: Awaited<ReturnType<InterviewerStore["load"]>>;
    try {
      stored = await store.load(roomCode);
    } catch (error) {
      if (!(error instanceof InterviewerStateInvalidError)) throw error;
      await this.reset(roomCode, token, error.reason);
      return null;
    }
    // close() may have run during the load, and it only stops runners that exist.
    if (this.isClosed) {
      await store.releaseLease(roomCode, token);
      return null;
    }
    const restored = sessionToRun(stored, {
      sessionId,
      endedProblemId: room.interviewerEndedProblemId,
    });
    const runner = new InterviewerRunner({
      roomCode,
      sessionId,
      token,
      room,
      restored,
      store,
      roomStore,
      io: this.options.io,
      logger: this.options.logger,
      agent: this.options.agent,
      renewIntervalMs: this.options.renewIntervalMs ?? DEFAULT_RENEW_INTERVAL_MS,
      onStopped: (stopped, reason) => this.onRunnerStopped(stopped, reason),
    });
    this.runners.set(roomCode, runner);
    this.options.logger.info({
      event: "interviewer_runner_started",
      ...roomCodeLogFields(roomCode),
      restored: restored !== null,
    });
    void runner.start();
    return runner;
  }

  private onRunnerStopped(runner: InterviewerRunner, reason: RunnerStopReason): void {
    const { roomCode } = runner;
    if (this.runners.get(roomCode) === runner) this.runners.delete(roomCode);
    if (this.isClosed) return;
    if (reason === "unavailable") {
      this.notices.runnerUnavailable(roomCode);
    } else if (reason === "invalid_state") {
      void this.locks.run(roomCode, () => this.reset(roomCode, runner.token, "too_large"));
    } else if (reason === "stopped" || reason === "session_ended") {
      // Picks up a session that started while this one stopped.
      void this.takeOver(roomCode);
    }
  }

  /** Turns the interviewer off after its state became unusable, and tells the room. */
  private async reset(roomCode: string, token: string, reason: string): Promise<void> {
    const { logger, roomStore, store, io } = this.options;
    logger.error(
      { event: "interviewer_state_invalid", ...roomCodeLogFields(roomCode), reason },
      "Interviewer state is unusable; turning the interviewer off",
    );
    try {
      const disabled = await roomStore.update(roomCode, disableInterviewerOn);
      await store.end(roomCode, token);
      if (disabled) {
        io.to(roomCode).emit(SocketEvents.ROOM_SYNC, disabled.sync);
        io.to(roomCode).emit(
          SocketEvents.INTERVIEWER_STATE,
          disabledStatePayload(disabled.interventionsUsed),
        );
      }
      io.to(roomCode).emit(SocketEvents.INTERVIEWER_ERROR, { message: INTERVIEWER_RESET });
    } catch (error) {
      this.warn("interviewer_reset_failed", roomCode, error);
    }
  }

  private warn(event: string, roomCode: string, error: unknown): void {
    this.options.logger.warn(
      { event, ...roomCodeLogFields(roomCode), ...redisErrorLogFields(error) },
      "Interviewer supervisor step failed",
    );
  }
}

import { randomUUID } from "node:crypto";
import { roomCodeSchema, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import type { RoomBus, RoomEvent } from "../../lib/roomBus.js";
import type { RoomStore } from "../../models/RoomStore.js";
import type { AgentConfig } from "./agentDeps.js";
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
import { RoomWatches } from "./roomWatches.js";

export const INTERVIEWER_UNAVAILABLE =
  "The AI interviewer is unavailable right now. Try again shortly.";
const INTERVIEWER_RESET = "The AI interviewer stopped after an error. Turn it on again to restart.";

const DEFAULT_RENEW_INTERVAL_MS = 5_000;
const DEFAULT_SWEEP_INTERVAL_MS = 5_000;

export interface InterviewerSupervisorOptions {
  bus: Pick<RoomBus, "publish" | "subscribe">;
  roomStore: Pick<RoomStore, "get" | "update">;
  store: InterviewerStore;
  io: Pick<Server, "to">;
  logger: Logger;
  agent: AgentConfig;
  /** Rooms with sockets on this instance; other entries are ignored. */
  localRoomCodes: () => Iterable<string>;
  /** Keep it well inside the store's lease TTL. */
  renewIntervalMs?: number;
  sweepIntervalMs?: number;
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
  private readonly locks = new Map<string, Promise<unknown>>();
  // Rooms already told about an outage, and rooms whose takeover failure was logged.
  private readonly toldUnavailable = new Set<string>();
  private readonly failing = new Set<string>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private isClosed = false;

  constructor(options: InterviewerSupervisorOptions) {
    this.options = options;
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
    await this.runners.get(roomCode)?.stop("room_gone");
    await this.options.store.destroy(roomCode).catch((error: unknown) => {
      this.warn("interviewer_destroy_failed", roomCode, error);
    });
    await this.options.bus.publish(roomCode, { type: "interviewer_stop" });
    await this.watches.unwatch(roomCode);
    this.toldUnavailable.delete(roomCode);
    this.failing.delete(roomCode);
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
    return this.exclusive(roomCode, () => this.tryTakeOver(roomCode));
  }

  private async tryTakeOver(roomCode: string): Promise<InterviewerRunner | null> {
    const existing = this.runners.get(roomCode);
    if (existing || this.isClosed) return existing ?? null;
    const token = randomUUID();
    let mayHoldLease = false;
    try {
      const sessionId = await this.activeSession(roomCode);
      if (!sessionId) return null;
      await this.watches.watch(roomCode);
      mayHoldLease = true;
      if (!(await this.options.store.acquireLease(roomCode, token))) return null;
      const runner = await this.launch(roomCode, sessionId, token);
      this.toldUnavailable.delete(roomCode);
      this.failing.delete(roomCode);
      return runner;
    } catch (error) {
      // A late acquire may still land; the release by token frees it once Redis answers.
      if (mayHoldLease)
        void this.options.store.releaseLease(roomCode, token).catch(() => undefined);
      if (!this.failing.has(roomCode)) {
        this.failing.add(roomCode);
        this.warn("interviewer_takeover_failed", roomCode, error);
      }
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
    const restored = stored?.sessionId === sessionId ? stored : null;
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
      this.tellUnavailable(roomCode);
    } else if (reason === "invalid_state") {
      void this.exclusive(roomCode, () => this.reset(roomCode, runner.token, "too_large"));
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

  private tellUnavailable(roomCode: string): void {
    if (this.toldUnavailable.has(roomCode)) return;
    this.toldUnavailable.add(roomCode);
    this.options.io
      .to(roomCode)
      .emit(SocketEvents.INTERVIEWER_ERROR, { message: INTERVIEWER_UNAVAILABLE });
  }

  /** Runs tasks for 1 room one at a time, so 1 instance starts at most 1 runner per room. */
  private exclusive<T>(roomCode: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(roomCode) ?? Promise.resolve();
    const next = previous.then(task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(roomCode, settled);
    void settled.then(() => {
      if (this.locks.get(roomCode) === settled) this.locks.delete(roomCode);
    });
    return next;
  }

  private warn(event: string, roomCode: string, error: unknown): void {
    this.options.logger.warn(
      { event, ...roomCodeLogFields(roomCode), ...redisErrorLogFields(error) },
      "Interviewer supervisor step failed",
    );
  }
}

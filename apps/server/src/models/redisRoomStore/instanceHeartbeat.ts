import type { Logger } from "pino";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import { withDeadline } from "../../lib/redis/deadline.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import { type InstanceLiveness, instanceIdSchema } from "../connectionOwner.js";
import { RoomStoreUnavailableError } from "../roomStoreErrors.js";

/** A command client that says when it has (re)connected, like a node-redis client. */
export interface HeartbeatClient extends RedisCommandClient {
  on(event: "ready", listener: () => void): unknown;
  off(event: "ready", listener: () => void): unknown;
}

export interface InstanceHeartbeatOptions {
  client: HeartbeatClient;
  commandTimeoutMs: number;
  keyPrefix: string;
  /** This process's id, the same one its metrics use. */
  instanceId: string;
  logger: Logger;
  /** How long the key lives without a refresh. Default 15s. */
  ttlMs?: number;
  /** Refresh period. Default a third of the TTL, so 2 missed beats are survived. */
  intervalMs?: number;
  /** Longest room write a join binding must outlive. Default 0. */
  bindWriteMs?: number;
  /** Monotonic milliseconds, so a wall clock step can't hide a lapse. */
  clock?: () => number;
}

const DEFAULT_TTL_MS = 15_000;

/** Gets the time between the last 2 landed beats. */
export type LapseListener = (gapMs: number) => void;

export function instanceKey(keyPrefix: string, instanceId: string): string {
  return `${keyPrefix}instance:${instanceId}`;
}

/** Keeps `{prefix}instance:{id}` alive while this process runs, and checks other ids. */
export class InstanceHeartbeat {
  readonly instanceId: string;
  private readonly options: InstanceHeartbeatOptions;
  private readonly ttlMs: number;
  private readonly intervalMs: number;
  private readonly bindWriteMs: number;
  private readonly clock: () => number;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private isClosed = false;
  /** Start of the current run of successful beats; undefined after a failure. */
  private beatingSince: number | undefined;
  /** When the last landed beat was sent. Its key lives at least a TTL from then. */
  private lastLandedSentAt: number | undefined;
  private readonly lapseListeners = new Set<LapseListener>();
  private readonly onReady = () => {
    // Peers may still be reconnecting, so this instance's own view starts over.
    this.beatingSince = undefined;
    void this.tick();
  };

  constructor(options: InstanceHeartbeatOptions) {
    this.instanceId = instanceIdSchema.parse(options.instanceId);
    this.options = options;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.intervalMs = options.intervalMs ?? Math.floor(this.ttlMs / 3);
    this.bindWriteMs = options.bindWriteMs ?? 0;
    this.clock = options.clock ?? (() => performance.now());
  }

  /**
   * Writes the first beat, then refreshes on a timer and on reconnect. Never rejects.
   * Resolves true when the first beat landed.
   */
  async start(): Promise<boolean> {
    if (this.timer || this.isClosed) return this.isBeating();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
    this.options.client.on("ready", this.onReady);
    await this.tick();
    return this.isBeating();
  }

  /**
   * True while the key surely outlives a write started now: the last landed beat is under
   * the TTL minus a command deadline old. Readiness and joins use it, so 1 failed beat is fine.
   */
  isBeating(): boolean {
    return this.keyOutlives(this.options.commandTimeoutMs);
  }

  /** True while the key surely outlives a room write that starts now. Joins bind users only then. */
  canBindUsers(): boolean {
    // The last attempt can start at the end of the budget, then read and write: 1 deadline each.
    return this.keyOutlives(2 * this.options.commandTimeoutMs + this.bindWriteMs);
  }

  /**
   * Called when a beat lands a TTL or more after the last one. The key may have expired in
   * between, so peers may have released this instance's users. Returns an unsubscribe.
   */
  onLapse(listener: LapseListener): () => void {
    this.lapseListeners.add(listener);
    return () => {
      this.lapseListeners.delete(listener);
    };
  }

  /** Sets the key with a full TTL. */
  async beat(): Promise<void> {
    const key = instanceKey(this.options.keyPrefix, this.instanceId);
    const sentAt = this.clock();
    try {
      const reply = await this.send(["SET", key, "1", "PX", String(this.ttlMs)]);
      if (reply !== "OK") throw new RoomStoreUnavailableError("SET");
    } catch (error) {
      this.beatingSince = undefined;
      throw error;
    }
    const landedAt = this.clock();
    this.beatingSince ??= landedAt;
    const previous = this.lastLandedSentAt;
    this.lastLandedSentAt = sentAt;
    if (previous !== undefined && landedAt - previous >= this.ttlMs) {
      this.notifyLapse(landedAt - previous);
    }
  }

  /**
   * Reads an instance's heartbeat key. "unknown" when the read fails, or when this
   * instance's own beats haven't succeeded for one interval plus the command deadline:
   * after an outage, other instances may not have beaten again yet.
   */
  async isInstanceAlive(instanceId: string): Promise<InstanceLiveness> {
    const id = instanceIdSchema.safeParse(instanceId);
    if (!id.success || !this.isOwnViewTrusted()) return "unknown";
    let reply: unknown;
    try {
      reply = await this.send(["EXISTS", instanceKey(this.options.keyPrefix, id.data)]);
    } catch (error) {
      this.options.logger.debug(
        { event: "instance_liveness_read_failed", ...redisErrorLogFields(error) },
        "Could not read a heartbeat key",
      );
      return "unknown";
    }
    if (reply === 1) return "alive";
    return reply === 0 && this.isOwnViewTrusted() ? "dead" : "unknown";
  }

  /** Stops beating and deletes the key, so other instances see this one gone at once. */
  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    this.beatingSince = undefined;
    this.lapseListeners.clear();
    clearInterval(this.timer);
    this.timer = undefined;
    this.options.client.off("ready", this.onReady);
    try {
      await this.send(["DEL", instanceKey(this.options.keyPrefix, this.instanceId)]);
    } catch (error) {
      this.options.logger.warn(
        { event: "instance_heartbeat_close_failed", ...redisErrorLogFields(error) },
        "Could not delete the heartbeat key; it expires on its own",
      );
    }
  }

  private keyOutlives(marginMs: number): boolean {
    if (this.isClosed || this.lastLandedSentAt === undefined) return false;
    return this.clock() - this.lastLandedSentAt < this.ttlMs - marginMs;
  }

  private notifyLapse(gapMs: number): void {
    for (const listener of [...this.lapseListeners]) {
      try {
        listener(gapMs);
      } catch (err) {
        this.options.logger.error(
          { event: "instance_heartbeat_lapse_listener_failed", err },
          "A heartbeat lapse listener failed",
        );
      }
    }
  }

  private isOwnViewTrusted(): boolean {
    if (this.isClosed || this.beatingSince === undefined) return false;
    return this.clock() - this.beatingSince >= this.intervalMs + this.options.commandTimeoutMs;
  }

  private async tick(): Promise<void> {
    if (this.inFlight || this.isClosed) return;
    this.inFlight = this.beat()
      .catch((error: unknown) => {
        this.options.logger.warn(
          { event: "instance_heartbeat_failed", ...redisErrorLogFields(error) },
          "Heartbeat failed; the next tick tries again",
        );
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    await this.inFlight;
  }

  private async send(command: string[]): Promise<unknown> {
    const operation = command[0] ?? "command";
    try {
      return await withDeadline(this.options.client.sendCommand(command), {
        operation,
        timeoutMs: this.options.commandTimeoutMs,
      });
    } catch (error) {
      throw new RoomStoreUnavailableError(operation, { cause: error });
    }
  }
}

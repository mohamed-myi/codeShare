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
}

const DEFAULT_TTL_MS = 15_000;

export function instanceKey(keyPrefix: string, instanceId: string): string {
  return `${keyPrefix}instance:${instanceId}`;
}

/** Keeps `{prefix}instance:{id}` alive while this process runs, and checks other ids. */
export class InstanceHeartbeat {
  readonly instanceId: string;
  private readonly options: InstanceHeartbeatOptions;
  private readonly ttlMs: number;
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private isClosed = false;
  /** Start of the current run of successful beats; undefined after a failure. */
  private beatingSince: number | undefined;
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

  /** True while the last beat landed. Until then peers may read this instance as dead. */
  isBeating(): boolean {
    return !this.isClosed && this.beatingSince !== undefined;
  }

  /** Sets the key with a full TTL. */
  async beat(): Promise<void> {
    const key = instanceKey(this.options.keyPrefix, this.instanceId);
    try {
      const reply = await this.send(["SET", key, "1", "PX", String(this.ttlMs)]);
      if (reply !== "OK") throw new RoomStoreUnavailableError("SET");
    } catch (error) {
      this.beatingSince = undefined;
      throw error;
    }
    this.beatingSince ??= Date.now();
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

  private isOwnViewTrusted(): boolean {
    if (this.isClosed || this.beatingSince === undefined) return false;
    return Date.now() - this.beatingSince >= this.intervalMs + this.options.commandTimeoutMs;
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

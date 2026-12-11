import type { Logger } from "pino";
import { redisErrorLogFields } from "../../lib/redis/clients.js";
import { withDeadline } from "../../lib/redis/deadline.js";
import type { RedisCommandClient } from "../../lib/reliabilityStore.js";
import { instanceIdSchema } from "../connectionOwner.js";
import { RoomStoreUnavailableError } from "../roomStoreErrors.js";

export interface InstanceHeartbeatOptions {
  client: RedisCommandClient;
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

  constructor(options: InstanceHeartbeatOptions) {
    this.instanceId = instanceIdSchema.parse(options.instanceId);
    this.options = options;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.intervalMs = options.intervalMs ?? Math.floor(this.ttlMs / 3);
  }

  /** Writes the first beat, then refreshes on a timer. Never rejects; failures are logged. */
  async start(): Promise<void> {
    if (this.timer || this.isClosed) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
    await this.tick();
  }

  /** Sets the key with a full TTL. */
  async beat(): Promise<void> {
    const key = instanceKey(this.options.keyPrefix, this.instanceId);
    const reply = await this.send(["SET", key, "1", "PX", String(this.ttlMs)]);
    if (reply !== "OK") throw new RoomStoreUnavailableError("SET");
  }

  /** False for an id whose key expired or was deleted. Rejects when Redis can't say. */
  async isInstanceAlive(instanceId: string): Promise<boolean> {
    const id = instanceIdSchema.safeParse(instanceId);
    if (!id.success) return false;
    const reply = await this.send(["EXISTS", instanceKey(this.options.keyPrefix, id.data)]);
    if (reply !== 0 && reply !== 1) throw new RoomStoreUnavailableError("EXISTS");
    return reply === 1;
  }

  /** Stops the timer and deletes the key, so other instances see this one gone at once. */
  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    try {
      await this.send(["DEL", instanceKey(this.options.keyPrefix, this.instanceId)]);
    } catch (error) {
      this.options.logger.warn(
        { event: "instance_heartbeat_close_failed", ...redisErrorLogFields(error) },
        "Could not delete the heartbeat key; it expires on its own",
      );
    }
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

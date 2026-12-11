import type { Logger } from "pino";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import type { RoomReplica } from "./yjsRedisRoom.js";
import type { SnapshotSync } from "./yjsSnapshotSync.js";

export interface ResyncOptions {
  logger: Logger;
  intervalMs: number;
  snapshots: SnapshotSync;
  rooms: () => Iterable<RoomReplica>;
  publishFullState: (room: RoomReplica) => Promise<void>;
  requestSync: (room: RoomReplica) => Promise<void>;
}

/** Retries rooms whose publish or save failed until Redis answers again. */
export class ResyncScheduler {
  private timer: NodeJS.Timeout | undefined;
  private isClosed = false;

  constructor(private readonly options: ResyncOptions) {}

  mark(room: RoomReplica): void {
    room.needsResync = true;
    if (this.timer || this.isClosed) return;
    this.timer = setInterval(() => this.runPending(), this.options.intervalMs);
    this.timer.unref();
  }

  /** After a reconnect, every loaded room may have missed messages. */
  markAll(): void {
    for (const room of this.options.rooms()) {
      if (room.isLoaded) this.mark(room);
    }
    this.runPending();
  }

  hasTimer(): boolean {
    return this.timer !== undefined;
  }

  close(): void {
    this.isClosed = true;
    this.stop();
  }

  private stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private runPending(): void {
    const pending = [...this.options.rooms()].filter((room) => room.needsResync);
    if (pending.length === 0) {
      this.stop();
      return;
    }
    for (const room of pending) void this.resync(room);
  }

  /** Converges after an outage: merge the snapshot, send our full state, ask for theirs. */
  private async resync(room: RoomReplica): Promise<void> {
    if (room.isResyncing || !room.isLoaded || room.isDestroyed) return;
    room.isResyncing = true;
    const { logger, snapshots } = this.options;
    try {
      await snapshots.applySnapshot(room);
      await this.options.publishFullState(room);
      await this.options.requestSync(room);
      room.needsResync = false;
      room.isDirty = true;
      await snapshots.flush(room, "if_dirty");
      logger.info(
        { event: "yjs_room_resynced", ...roomCodeLogFields(room.code) },
        "Yjs room resynced with Redis",
      );
    } catch (error) {
      logger.debug(
        {
          event: "yjs_resync_failed",
          ...roomCodeLogFields(room.code),
          ...redisErrorLogFields(error),
        },
        "Yjs room resync failed; it's retried",
      );
    } finally {
      room.isResyncing = false;
    }
  }
}

import type { Logger } from "pino";
import * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import type { SnapshotRecord, YjsSnapshotStore } from "../lib/redis/yjsSnapshotStore.js";
import type { RoomReplica } from "./yjsRedisRoom.js";
import { DocTooLargeError, type FlushMode } from "./yjsReplication.js";
import { SNAPSHOT_ORIGIN } from "./yjsSharedDoc.js";

const MAX_SAVE_ATTEMPTS = 5;
const OVERSIZE_WARNING_INTERVAL_MS = 60_000;

/** Where a change came from: this instance's clients or another instance. */
export type ChangeSource = "local" | "remote";

export interface SnapshotSyncOptions {
  store: YjsSnapshotStore;
  logger: Logger;
  maxDocBytes: number;
  saveDebounceMs: number;
  saveMaxDelayMs: number;
  remoteSaveDebounceMs: number;
  afterSnapshotRead?: (roomCode: string) => Promise<void>;
  /** Called when a save fails, so the room is saved again later. */
  onSaveFailed: (room: RoomReplica) => void;
}

export class SnapshotTooLargeError extends Error {
  override readonly name = "SnapshotTooLargeError";
}

export class SnapshotConflictError extends Error {
  override readonly name = "SnapshotConflictError";
}

/** Debounced saves of each room's full state, merged with the stored snapshot. */
export class SnapshotSync {
  private readonly options: SnapshotSyncOptions;

  constructor(options: SnapshotSyncOptions) {
    this.options = options;
  }

  /**
   * Saves after a quiet period, and at most saveMaxDelayMs after the first unsaved change.
   * A remote change never delays a save that is already scheduled.
   */
  scheduleSave(room: RoomReplica, source: ChangeSource): void {
    if (room.isDestroyed || (source === "remote" && room.saveTimer)) return;
    const now = Date.now();
    room.firstDirtyAt ??= now;
    const untilMaxDelay = room.firstDirtyAt + this.options.saveMaxDelayMs - now;
    const debounceMs =
      source === "local" ? this.options.saveDebounceMs : this.options.remoteSaveDebounceMs;
    const delay = Math.max(0, Math.min(debounceMs, untilMaxDelay));
    clearTimeout(room.saveTimer);
    room.saveTimer = setTimeout(() => {
      room.saveTimer = undefined;
      this.flush(room, "if_dirty").catch(() => undefined);
    }, delay);
    room.saveTimer.unref();
  }

  cancelSave(room: RoomReplica): void {
    clearTimeout(room.saveTimer);
    room.saveTimer = undefined;
    room.firstDirtyAt = undefined;
  }

  /** Reads the stored snapshot and merges it into the local doc. */
  async applySnapshot(room: RoomReplica): Promise<SnapshotRecord> {
    const record = await this.options.store.read(room.code);
    if (!record.state) return record;
    if (record.state.byteLength > this.options.maxDocBytes) {
      this.options.logger.warn(
        {
          event: "yjs_snapshot_rejected",
          ...roomCodeLogFields(room.code),
          size_bytes: record.state.byteLength,
          reason: "snapshot_too_large",
        },
        "Rejected oversized Yjs snapshot",
      );
      throw new SnapshotTooLargeError("Stored snapshot is over the document size limit");
    }
    Y.applyUpdate(room.doc, record.state, SNAPSHOT_ORIGIN);
    return record;
  }

  /** Saves one room at a time; a call during a save waits and then saves again. */
  flush(room: RoomReplica, mode: FlushMode): Promise<void> {
    const previous = room.saving ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.saveOnce(room, mode));
    room.saving = run;
    run.then(
      () => this.clearSaving(room, run),
      () => this.clearSaving(room, run),
    );
    return run;
  }

  private clearSaving(room: RoomReplica, run: Promise<void>): void {
    if (room.saving === run) room.saving = undefined;
  }

  private async saveOnce(room: RoomReplica, mode: FlushMode): Promise<void> {
    if (room.isDestroyed || (mode === "if_dirty" && !room.isDirty)) return;
    // Unchanged since a rejection for size, so reading Redis again can't help.
    if (mode === "if_dirty" && room.oversizedStateBytes !== null) {
      throw new DocTooLargeError(room.oversizedStateBytes);
    }
    this.cancelSave(room);
    try {
      await this.writeMerged(room);
      room.oversizedStateBytes = null;
    } catch (error) {
      room.isDirty = true;
      // A resync can't make the doc smaller, so it isn't scheduled.
      if (error instanceof DocTooLargeError) {
        room.oversizedStateBytes = error.sizeBytes;
        this.warnOversized(room, error.sizeBytes);
        throw error;
      }
      this.options.logger.warn(
        {
          event: "yjs_snapshot_save_failed",
          ...roomCodeLogFields(room.code),
          ...redisErrorLogFields(error),
        },
        "Yjs snapshot save failed; it's retried",
      );
      this.options.onSaveFailed(room);
      throw error;
    }
  }

  /** Read, merge into the doc, then compare-and-set on the version read; retried on conflict. */
  private async writeMerged(room: RoomReplica): Promise<void> {
    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
      if (room.isDestroyed) return;
      const record = await this.applySnapshot(room);
      await this.options.afterSnapshotRead?.(room.code);
      // Checked in the same tick as the write, so a destroyed room's key is never recreated.
      if (room.isDestroyed) return;
      room.isDirty = false;
      const state = Y.encodeStateAsUpdate(room.doc);
      if (state.byteLength > this.options.maxDocBytes) {
        throw new DocTooLargeError(state.byteLength);
      }
      const result = await this.options.store.save(room.code, {
        expectedVersion: record.version,
        state,
      });
      if (result.saved) return;
      room.isDirty = true;
      this.options.logger.debug(
        { event: "yjs_snapshot_save_conflict", ...roomCodeLogFields(room.code), attempt },
        "Yjs snapshot changed during the save; merging again",
      );
    }
    throw new SnapshotConflictError("Yjs snapshot kept changing during the save");
  }

  private warnOversized(room: RoomReplica, sizeBytes: number): void {
    const now = Date.now();
    if (now - room.lastOversizeWarningAt < OVERSIZE_WARNING_INTERVAL_MS) return;
    room.lastOversizeWarningAt = now;
    this.options.logger.warn(
      {
        event: "yjs_snapshot_save_rejected",
        ...roomCodeLogFields(room.code),
        size_bytes: sizeBytes,
        reason: "document_too_large",
      },
      "Yjs document is over the size limit; the snapshot was not saved and the doc stays loaded",
    );
  }
}

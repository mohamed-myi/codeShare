import type { BinaryListener } from "../lib/redis/binaryPubSub.js";
import type { WSSharedDoc } from "./yjsSharedDoc.js";

export function updateChannel(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}ydoc:${roomCode}:u`;
}

export function awarenessChannel(keyPrefix: string, roomCode: string): string {
  return `${keyPrefix}ydoc:${roomCode}:a`;
}

export interface PendingSync {
  remaining: number;
  readonly finish: () => void;
}

export interface RemoteAwareness {
  readonly clientIds: Set<number>;
  heardAt: number;
}

export interface RoomListeners {
  readonly update: BinaryListener;
  readonly awareness: BinaryListener;
}

/** Replication state of one room's doc on this instance. */
export class RoomReplica {
  readonly doc: WSSharedDoc;
  readonly listeners: RoomListeners;
  /** Awareness client ids reported by each other instance, by instance id. */
  readonly remoteAwareness = new Map<string, RemoteAwareness>();
  /** Sync requests this instance sent and still waits on, by nonce. */
  readonly pendingSyncs = new Map<string, PendingSync>();
  isLoaded = false;
  isDestroyed = false;
  /** Has changes that the snapshot may not hold yet. */
  isDirty = false;
  /** A publish or save failed, so other instances or the snapshot may be behind. */
  needsResync = false;
  isResyncing = false;
  saveTimer: NodeJS.Timeout | undefined;
  firstDirtyAt: number | undefined;
  saving: Promise<void> | undefined;
  lastSyncRequestAt = 0;
  lastOversizeWarningAt = Number.NEGATIVE_INFINITY;
  /** Size when a save was last rejected for size; null once the doc changes or saves. */
  oversizedStateBytes: number | null = null;

  constructor(doc: WSSharedDoc, listeners: RoomListeners) {
    this.doc = doc;
    this.listeners = listeners;
  }

  get code(): string {
    return this.doc.name;
  }

  /** Ends every wait on a sync reply, so no load waits on a room that is going away. */
  finishPendingSyncs(): void {
    for (const pending of this.pendingSyncs.values()) pending.finish();
    this.pendingSyncs.clear();
  }
}

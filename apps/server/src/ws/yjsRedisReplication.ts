import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { type BinaryPubSub, createBinaryPubSub } from "../lib/redis/binaryPubSub.js";
import { type RedisClients, redisErrorLogFields } from "../lib/redis/clients.js";
import { createYjsSnapshotStore, type YjsSnapshotStore } from "../lib/redis/yjsSnapshotStore.js";
import { DocUnavailableError } from "./roomDocs.js";
import { AwarenessRelay } from "./yjsAwarenessRelay.js";
import { encodeFrame, FrameKind, newInstanceId } from "./yjsFrames.js";
import { awarenessChannel, RoomReplica, updateChannel } from "./yjsRedisRoom.js";
import { RemoteFrameHandler } from "./yjsRemoteFrames.js";
import type {
  CreateReplication,
  DocReplication,
  FlushMode,
  ReplicationHost,
  ReplicationInspection,
} from "./yjsReplication.js";
import { type AwarenessChange, isLocalOrigin, type WSSharedDoc } from "./yjsSharedDoc.js";
import { SnapshotSync } from "./yjsSnapshotSync.js";

export interface RedisReplicationTuning {
  saveDebounceMs: number;
  saveMaxDelayMs: number;
  /** How long a load waits for other instances to send edits they hold but haven't saved. */
  syncReplyTimeoutMs: number;
  /** Retry period for rooms whose publish or save failed. */
  resyncIntervalMs: number;
  awarenessTimeoutMs: number;
  /** Longer than the worst case inside the lease: a read plus every save attempt. */
  switchLeaseMs: number;
  switchLeaseWaitMs: number;
}

export interface ReplicationTestHooks {
  afterSubscribe?: (roomCode: string) => Promise<void>;
  afterSnapshotRead?: (roomCode: string) => Promise<void>;
  insideSwitchLease?: (roomCode: string) => Promise<void>;
}

export interface RedisReplicationOptions {
  clients: RedisClients;
  keyPrefix: string;
  logger: Logger;
  maxDocBytes: number;
  maxMessageBytes: number;
  snapshotTtlMs: number;
  tuning?: Partial<RedisReplicationTuning>;
  testHooks?: ReplicationTestHooks;
}

const LEASE_RETRY_MS = 25;

export function defaultReplicationTuning(commandTimeoutMs: number): RedisReplicationTuning {
  const switchLeaseMs = commandTimeoutMs * 12;
  return {
    saveDebounceMs: 1_000,
    saveMaxDelayMs: 5_000,
    syncReplyTimeoutMs: commandTimeoutMs,
    resyncIntervalMs: 2_000,
    awarenessTimeoutMs: 30_000,
    switchLeaseMs,
    switchLeaseWaitMs: switchLeaseMs + commandTimeoutMs,
  };
}

export function createRedisReplication(options: RedisReplicationOptions): CreateReplication {
  return (host) => new RedisReplication(options, host);
}

/**
 * One logical document per room across instances. Each instance keeps its own Y.Doc and
 * exchanges updates over Redis pub/sub. Yjs updates are commutative and idempotent, so a
 * duplicate or out-of-order delivery is safe.
 */
class RedisReplication implements DocReplication {
  readonly persistsDocs = true;
  private readonly rooms = new Map<string, RoomReplica>();
  private readonly instanceId = newInstanceId();
  private readonly options: RedisReplicationOptions;
  private readonly tuning: RedisReplicationTuning;
  private readonly pubsub: BinaryPubSub;
  private readonly store: YjsSnapshotStore;
  private readonly snapshots: SnapshotSync;
  private readonly awareness: AwarenessRelay;
  private readonly frames: RemoteFrameHandler;
  private readonly onSubscriberReady = () => this.resyncAll();
  private resyncTimer: NodeJS.Timeout | undefined;
  private isClosed = false;

  constructor(options: RedisReplicationOptions, host: ReplicationHost) {
    const { clients, logger } = options;
    this.options = options;
    this.tuning = { ...defaultReplicationTuning(clients.commandTimeoutMs), ...options.tuning };
    this.pubsub = createBinaryPubSub({ clients, logger });
    this.store = createYjsSnapshotStore({
      clients,
      keyPrefix: options.keyPrefix,
      ttlMs: options.snapshotTtlMs,
      leaseMs: this.tuning.switchLeaseMs,
    });
    this.snapshots = new SnapshotSync({
      store: this.store,
      logger,
      maxDocBytes: options.maxDocBytes,
      saveDebounceMs: this.tuning.saveDebounceMs,
      saveMaxDelayMs: this.tuning.saveMaxDelayMs,
      afterSnapshotRead: options.testHooks?.afterSnapshotRead,
      onSaveFailed: (room) => this.markResync(room),
    });
    const ownInstanceId = this.instanceId.toString("hex");
    this.awareness = new AwarenessRelay({
      logger,
      ownInstanceId,
      maxMessageBytes: options.maxMessageBytes,
      awarenessTimeoutMs: this.tuning.awarenessTimeoutMs,
      publish: (room, update) => this.publishLocal(room, FrameKind.Awareness, update),
    });
    this.frames = new RemoteFrameHandler({
      logger,
      ownInstanceId,
      maxDocBytes: options.maxDocBytes,
      maxMessageBytes: options.maxMessageBytes,
      syncRetryMs: this.tuning.resyncIntervalMs,
      reply: (room, kind, body) => this.publishLocal(room, kind, body),
      requestSync: (room) => this.requestSync(room, false),
      publishAwareness: (room) => this.awareness.publishLocalStates(room),
      onDestroyed: (room) => this.onRemoteDestroy(host, room),
    });
    clients.subscriber.on("ready", this.onSubscriberReady);
  }

  async attach(doc: WSSharedDoc): Promise<void> {
    if (this.isClosed) throw new DocUnavailableError("registry_closed");
    if (this.rooms.has(doc.name)) throw new Error("Yjs room is already attached");
    const room: RoomReplica = new RoomReplica(doc, {
      update: (message) => this.frames.onMessage(room, message),
      awareness: (message) => this.awareness.onMessage(room, message),
    });
    this.rooms.set(doc.name, room);
    try {
      // Subscribe before reading the snapshot, so no update published in between is missed.
      await this.pubsub.subscribe(this.updateChannel(room), room.listeners.update);
      await this.pubsub.subscribe(this.awarenessChannel(room), room.listeners.awareness);
      await this.options.testHooks?.afterSubscribe?.(room.code);
      await this.snapshots.applySnapshot(room);
      await this.requestSync(room, true);
      room.isLoaded = true;
    } catch (error) {
      this.detach(doc);
      throw error;
    }
  }

  detach(doc: WSSharedDoc): void {
    const room = this.roomFor(doc);
    if (!room) return;
    this.rooms.delete(room.code);
    this.snapshots.cancelSave(room);
    room.finishPendingSyncs();
    this.awareness.forget(room);
    this.unsubscribe(this.updateChannel(room), room.listeners.update);
    this.unsubscribe(this.awarenessChannel(room), room.listeners.awareness);
  }

  async flush(doc: WSSharedDoc, mode: FlushMode): Promise<void> {
    const room = this.roomFor(doc);
    if (!room?.isLoaded) return;
    await this.snapshots.flush(room, mode);
  }

  onUpdate(doc: WSSharedDoc, update: Uint8Array, origin: unknown): void {
    const room = this.roomFor(doc);
    if (!room) return;
    room.isDirty = true;
    if (!isLocalOrigin(origin)) return;
    this.publishLocal(room, FrameKind.Update, update);
    this.snapshots.scheduleSave(room);
  }

  onAwareness(doc: WSSharedDoc, change: AwarenessChange, update: Uint8Array, origin: unknown) {
    const room = this.roomFor(doc);
    if (room) this.awareness.onChange(room, change, update, origin);
  }

  async replaceText(doc: WSSharedDoc, write: () => void): Promise<void> {
    const room = this.roomFor(doc);
    if (!room) throw new DocUnavailableError("room_destroyed");
    const token = randomUUID();
    await this.acquireLease(room.code, token);
    try {
      await this.options.testHooks?.insideSwitchLease?.(room.code);
      // Catch up with the last switch, so its text is deleted rather than kept beside ours.
      await this.snapshots.applySnapshot(room);
      write();
      await this.snapshots.flush(room, "always");
    } finally {
      await this.releaseLease(room.code, token);
    }
  }

  async destroy(roomCode: string): Promise<void> {
    const room = this.rooms.get(roomCode);
    if (room) room.isDestroyed = true;
    try {
      await this.store.remove(roomCode);
      await this.pubsub.publish(
        updateChannel(this.options.keyPrefix, roomCode),
        encodeFrame(FrameKind.Destroy, this.instanceId, new Uint8Array()),
      );
    } catch (error) {
      this.options.logger.warn(
        {
          event: "yjs_destroy_failed",
          ...roomCodeLogFields(roomCode),
          ...redisErrorLogFields(error),
        },
        "Yjs snapshot delete or destroy notice failed",
      );
    }
  }

  close(): void {
    this.isClosed = true;
    clearInterval(this.resyncTimer);
    this.resyncTimer = undefined;
    this.awareness.close();
    this.options.clients.subscriber.off("ready", this.onSubscriberReady);
    this.pubsub.close();
  }

  inspect(): ReplicationInspection {
    const rooms = [...this.rooms.values()];
    return {
      rooms: rooms.length,
      listeners: this.pubsub.listenerCount(),
      saveTimers: rooms.filter((room) => room.saveTimer !== undefined).length,
      pendingSyncs: rooms.reduce((sum, room) => sum + room.pendingSyncs.size, 0),
      remoteAwarenessInstances: this.awareness.trackedInstanceCount(),
      backgroundTimers: Number(this.awareness.hasTimer()) + Number(this.resyncTimer !== undefined),
    };
  }

  private roomFor(doc: WSSharedDoc): RoomReplica | undefined {
    const room = this.rooms.get(doc.name);
    return room?.doc === doc ? room : undefined;
  }

  private updateChannel(room: RoomReplica): string {
    return updateChannel(this.options.keyPrefix, room.code);
  }

  private awarenessChannel(room: RoomReplica): string {
    return awarenessChannel(this.options.keyPrefix, room.code);
  }

  private publish(room: RoomReplica, kind: FrameKind, body: Uint8Array): Promise<void> {
    const channel =
      kind === FrameKind.Awareness ? this.awarenessChannel(room) : this.updateChannel(room);
    return this.pubsub.publish(channel, encodeFrame(kind, this.instanceId, body));
  }

  /** Local clients keep working when this fails; the room is marked to resync instead. */
  private publishLocal(room: RoomReplica, kind: FrameKind, body: Uint8Array): void {
    this.publish(room, kind, body).catch((error: unknown) => {
      if (!room.needsResync) {
        this.options.logger.warn(
          {
            event: "yjs_publish_failed",
            ...roomCodeLogFields(room.code),
            ...redisErrorLogFields(error),
          },
          "Yjs update publish failed; the room resyncs when Redis answers",
        );
      }
      this.markResync(room);
    });
  }

  /** Asks every other instance with the room loaded for the edits this doc lacks. */
  private async requestSync(room: RoomReplica, waitForReplies: boolean): Promise<void> {
    room.lastSyncRequestAt = Date.now();
    const others = (await this.pubsub.countSubscribers(this.updateChannel(room))) - 1;
    if (others <= 0 || room.isDestroyed) return;
    const request = this.frames.newSyncRequest(room);
    const limits = { count: others, timeoutMs: this.tuning.syncReplyTimeoutMs };
    const replies = waitForReplies ? this.frames.awaitReplies(room, request, limits) : undefined;
    try {
      await this.publish(room, FrameKind.SyncRequest, request.body);
    } catch (error) {
      room.finishPendingSyncs();
      throw error;
    }
    await replies;
  }

  private onRemoteDestroy(host: ReplicationHost, room: RoomReplica): void {
    room.isDestroyed = true;
    host.dropDoc(room.code);
    // Same connection as any save already sent, so this delete runs after it.
    this.store.remove(room.code).catch((error: unknown) => {
      this.options.logger.warn(
        {
          event: "yjs_destroy_failed",
          ...roomCodeLogFields(room.code),
          ...redisErrorLogFields(error),
        },
        "Yjs snapshot delete after a destroy notice failed",
      );
    });
  }

  private async acquireLease(roomCode: string, token: string): Promise<void> {
    const giveUpAt = Date.now() + this.tuning.switchLeaseWaitMs;
    for (;;) {
      try {
        if (await this.store.acquireLease(roomCode, token)) return;
      } catch (error) {
        // The SET may still land later; a release by token after it is safe.
        void this.releaseLease(roomCode, token);
        throw new DocUnavailableError("lease_unavailable", { cause: error });
      }
      if (Date.now() >= giveUpAt) throw new DocUnavailableError("lease_unavailable");
      await new Promise<void>((resolve) => setTimeout(resolve, LEASE_RETRY_MS).unref());
    }
  }

  private async releaseLease(roomCode: string, token: string): Promise<void> {
    try {
      await this.store.releaseLease(roomCode, token);
    } catch (error) {
      this.options.logger.warn(
        {
          event: "yjs_switch_lease_release_failed",
          ...roomCodeLogFields(roomCode),
          ...redisErrorLogFields(error),
        },
        "Yjs switch lease release failed; it expires on its own",
      );
    }
  }

  private unsubscribe(channel: string, listener: (message: Buffer) => void): void {
    this.pubsub.unsubscribe(channel, listener).catch((error: unknown) => {
      this.options.logger.warn(
        { event: "yjs_unsubscribe_failed", ...redisErrorLogFields(error) },
        "Yjs channel unsubscribe failed; it's sent again on the next reconnect",
      );
    });
  }

  private markResync(room: RoomReplica): void {
    room.needsResync = true;
    if (this.resyncTimer || this.isClosed) return;
    this.resyncTimer = setInterval(() => this.resyncPending(), this.tuning.resyncIntervalMs);
    this.resyncTimer.unref();
  }

  private resyncAll(): void {
    for (const room of this.rooms.values()) {
      if (room.isLoaded) this.markResync(room);
    }
    this.resyncPending();
  }

  private resyncPending(): void {
    const pending = [...this.rooms.values()].filter((room) => room.needsResync);
    if (pending.length === 0) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = undefined;
      return;
    }
    for (const room of pending) void this.resync(room);
  }

  /** Converges after an outage: merge the snapshot, send our full state, ask for theirs. */
  private async resync(room: RoomReplica): Promise<void> {
    if (room.isResyncing || !room.isLoaded || room.isDestroyed) return;
    room.isResyncing = true;
    try {
      await this.snapshots.applySnapshot(room);
      await this.publish(room, FrameKind.Update, Y.encodeStateAsUpdate(room.doc));
      await this.requestSync(room, false);
      room.needsResync = false;
      room.isDirty = true;
      await this.snapshots.flush(room, "if_dirty");
      this.options.logger.info(
        { event: "yjs_room_resynced", ...roomCodeLogFields(room.code) },
        "Yjs room resynced with Redis",
      );
    } catch (error) {
      this.options.logger.debug(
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

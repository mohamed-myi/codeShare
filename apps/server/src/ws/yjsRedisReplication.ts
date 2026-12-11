import * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { type BinaryPubSub, createBinaryPubSub } from "../lib/redis/binaryPubSub.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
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
import {
  defaultReplicationTuning,
  type RedisReplicationOptions,
  type RedisReplicationTuning,
} from "./yjsReplicationTuning.js";
import { ResyncScheduler } from "./yjsResync.js";
import {
  type AwarenessChange,
  isLocalOrigin,
  SNAPSHOT_ORIGIN,
  type WSSharedDoc,
} from "./yjsSharedDoc.js";
import { SnapshotSync } from "./yjsSnapshotSync.js";
import { SwitchLease } from "./yjsSwitchLease.js";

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
  private readonly lease: SwitchLease;
  private readonly resync: ResyncScheduler;
  private readonly onSubscriberReady = () => this.resync.markAll();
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
    this.lease = new SwitchLease({
      store: this.store,
      logger,
      waitMs: this.tuning.switchLeaseWaitMs,
    });
    this.snapshots = new SnapshotSync({
      store: this.store,
      logger,
      maxDocBytes: options.maxDocBytes,
      saveDebounceMs: this.tuning.saveDebounceMs,
      saveMaxDelayMs: this.tuning.saveMaxDelayMs,
      remoteSaveDebounceMs: this.tuning.remoteSaveDebounceMs,
      afterSnapshotRead: options.testHooks?.afterSnapshotRead,
      onSaveFailed: (room) => this.resync.mark(room),
    });
    this.resync = new ResyncScheduler({
      logger,
      intervalMs: this.tuning.resyncIntervalMs,
      snapshots: this.snapshots,
      rooms: () => this.rooms.values(),
      publishFullState: (room) =>
        this.publish(room, FrameKind.Update, Y.encodeStateAsUpdate(room.doc)),
      requestSync: (room) => this.requestSync(room, false),
    });
    this.awareness = this.createAwarenessRelay();
    this.frames = this.createFrameHandler(host);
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
    room.oversizedStateBytes = null;
    if (origin === SNAPSHOT_ORIGIN) return;
    if (!isLocalOrigin(origin)) {
      this.snapshots.scheduleSave(room, "remote");
      return;
    }
    this.publishLocal(room, FrameKind.Update, update);
    this.snapshots.scheduleSave(room, "local");
  }

  onAwareness(doc: WSSharedDoc, change: AwarenessChange, update: Uint8Array, origin: unknown) {
    const room = this.roomFor(doc);
    if (room) this.awareness.onChange(room, change, update, origin);
  }

  async replaceText(doc: WSSharedDoc, write: () => void): Promise<void> {
    const room = this.roomFor(doc);
    if (!room) throw new DocUnavailableError("room_destroyed");
    await this.lease.run(room.code, async () => {
      await this.options.testHooks?.insideSwitchLease?.(room.code);
      // Catch up with the last switch, so its text is deleted rather than kept beside ours.
      await this.snapshots.applySnapshot(room);
      write();
      // The text is written and published, so a rejection always means "not written".
      // A failed save already logged and marked the room for resync.
      await this.snapshots.flush(room, "always").catch(() => undefined);
    });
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
    this.resync.close();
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
      backgroundTimers: Number(this.awareness.hasTimer()) + Number(this.resync.hasTimer()),
    };
  }

  private createAwarenessRelay(): AwarenessRelay {
    return new AwarenessRelay({
      logger: this.options.logger,
      ownInstanceId: this.instanceId.toString("hex"),
      maxMessageBytes: this.options.maxMessageBytes,
      awarenessTimeoutMs: this.tuning.awarenessTimeoutMs,
      publish: (room, update) => this.publishLocal(room, FrameKind.Awareness, update),
    });
  }

  private createFrameHandler(host: ReplicationHost): RemoteFrameHandler {
    return new RemoteFrameHandler({
      logger: this.options.logger,
      ownInstanceId: this.instanceId.toString("hex"),
      maxDocBytes: this.options.maxDocBytes,
      maxMessageBytes: this.options.maxMessageBytes,
      syncRetryMs: this.tuning.resyncIntervalMs,
      reply: (room, kind, body) => this.publishLocal(room, kind, body),
      requestSync: (room) => this.requestSync(room, false),
      publishAwareness: (room) => this.awareness.publishLocalStates(room),
      onDestroyed: (room) => this.onRemoteDestroy(host, room),
    });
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
      this.resync.mark(room);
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

  private unsubscribe(channel: string, listener: (message: Buffer) => void): void {
    this.pubsub.unsubscribe(channel, listener).catch((error: unknown) => {
      this.options.logger.warn(
        { event: "yjs_unsubscribe_failed", ...redisErrorLogFields(error) },
        "Yjs channel unsubscribe failed; it's sent again on the next reconnect",
      );
    });
  }
}

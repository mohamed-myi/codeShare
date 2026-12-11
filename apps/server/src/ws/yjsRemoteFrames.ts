import type { Logger } from "pino";
import * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import {
  decodeFrame,
  decodeNonced,
  encodeNonced,
  type Frame,
  FrameKind,
  newNonce,
} from "./yjsFrames.js";
import type { RoomReplica } from "./yjsRedisRoom.js";
import { RemoteOrigin } from "./yjsSharedDoc.js";

const NONCE_OVERHEAD_BYTES = 16;

export interface RemoteFrameHandlerOptions {
  logger: Logger;
  ownInstanceId: string;
  maxDocBytes: number;
  maxMessageBytes: number;
  /** Minimum time between sync requests sent to repair missing updates. */
  syncRetryMs: number;
  reply: (room: RoomReplica, kind: FrameKind, body: Uint8Array) => void;
  requestSync: (room: RoomReplica) => Promise<void>;
  publishAwareness: (room: RoomReplica) => void;
  onDestroyed: (room: RoomReplica) => void;
}

export interface SyncRequest {
  readonly nonce: string;
  readonly body: Uint8Array;
}

/** Applies frames that arrive on a room's update channel. */
export class RemoteFrameHandler {
  private readonly options: RemoteFrameHandlerOptions;

  constructor(options: RemoteFrameHandlerOptions) {
    this.options = options;
  }

  /** Never throws: a throwing listener would stop later messages on the shared subscriber. */
  onMessage(room: RoomReplica, message: Buffer): void {
    try {
      const frame = decodeFrame(message);
      if (!frame) {
        this.reject(room, "invalid_frame", message.byteLength);
        return;
      }
      if (frame.instanceId === this.options.ownInstanceId || room.isDestroyed) return;
      if (frame.body.byteLength > this.maxBodyBytes(frame.kind)) {
        this.reject(room, "message_too_large", frame.body.byteLength);
        return;
      }
      this.dispatch(room, frame);
    } catch (error) {
      this.options.logger.warn(
        {
          event: "yjs_remote_message_failed",
          ...roomCodeLogFields(room.code),
          size_bytes: message.byteLength,
          error_name: error instanceof Error ? error.name : "unknown",
        },
        "Failed to apply a Yjs message from Redis",
      );
    }
  }

  newSyncRequest(room: RoomReplica): SyncRequest {
    const nonce = newNonce();
    return {
      nonce: nonce.toString("hex"),
      body: encodeNonced(nonce, Y.encodeStateVector(room.doc)),
    };
  }

  /** Resolves after `count` replies or the timeout, whichever comes first. Never rejects. */
  awaitReplies(
    room: RoomReplica,
    request: SyncRequest,
    limits: { count: number; timeoutMs: number },
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        room.pendingSyncs.delete(request.nonce);
        resolve();
      };
      const timer = setTimeout(finish, limits.timeoutMs);
      timer.unref();
      room.pendingSyncs.set(request.nonce, { remaining: limits.count, finish });
    });
  }

  private maxBodyBytes(kind: FrameKind): number {
    switch (kind) {
      case FrameKind.Update:
        return this.options.maxDocBytes;
      case FrameKind.SyncReply:
        return this.options.maxDocBytes + NONCE_OVERHEAD_BYTES;
      case FrameKind.SyncRequest:
        return this.options.maxMessageBytes;
      case FrameKind.Destroy:
        return 0;
      default:
        return Number.POSITIVE_INFINITY;
    }
  }

  private dispatch(room: RoomReplica, frame: Frame): void {
    switch (frame.kind) {
      case FrameKind.Update:
        this.applyUpdate(room, frame.body, frame.instanceId);
        return;
      case FrameKind.SyncRequest:
        this.answerSync(room, frame.body);
        return;
      case FrameKind.SyncReply:
        this.receiveReply(room, frame);
        return;
      case FrameKind.Destroy:
        this.options.onDestroyed(room);
        return;
      default:
        this.reject(room, "unexpected_kind", frame.body.byteLength);
    }
  }

  private applyUpdate(room: RoomReplica, update: Uint8Array, instanceId: string): void {
    Y.applyUpdate(room.doc, update, new RemoteOrigin(instanceId));
    this.repairMissingUpdates(room);
  }

  private answerSync(room: RoomReplica, body: Uint8Array): void {
    const request = decodeNonced(body);
    if (!request) {
      this.reject(room, "invalid_sync_request", body.byteLength);
      return;
    }
    const missing = Y.encodeStateAsUpdate(room.doc, request.payload);
    this.options.reply(room, FrameKind.SyncReply, encodeNonced(request.nonceBytes, missing));
    this.options.publishAwareness(room);
  }

  private receiveReply(room: RoomReplica, frame: Frame): void {
    const reply = decodeNonced(frame.body);
    if (!reply) {
      this.reject(room, "invalid_sync_reply", frame.body.byteLength);
      return;
    }
    this.applyUpdate(room, reply.payload, frame.instanceId);
    const pending = room.pendingSyncs.get(reply.nonce);
    if (!pending) return;
    pending.remaining -= 1;
    if (pending.remaining <= 0) pending.finish();
  }

  /** Updates that depend on a missed one wait as pending; a sync request fills the gap. */
  private repairMissingUpdates(room: RoomReplica): void {
    const store = room.doc.store;
    if (!room.isLoaded || (!store.pendingStructs && !store.pendingDs)) return;
    if (Date.now() - room.lastSyncRequestAt < this.options.syncRetryMs) return;
    this.options.requestSync(room).catch((error: unknown) => {
      this.options.logger.debug(
        {
          event: "yjs_sync_request_failed",
          ...roomCodeLogFields(room.code),
          ...redisErrorLogFields(error),
        },
        "Yjs sync request failed",
      );
    });
  }

  private reject(room: RoomReplica, reason: string, sizeBytes: number): void {
    this.options.logger.warn(
      {
        event: "yjs_remote_message_rejected",
        ...roomCodeLogFields(room.code),
        channel: "update",
        reason,
        size_bytes: sizeBytes,
      },
      "Rejected a Yjs message from Redis",
    );
  }
}

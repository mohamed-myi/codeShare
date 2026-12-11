import type { Logger } from "pino";
import * as awarenessProtocol from "y-protocols/awareness.js";
import { roomCodeLogFields } from "../lib/logger.js";
import { decodeFrame, FrameKind } from "./yjsFrames.js";
import type { RoomReplica } from "./yjsRedisRoom.js";
import {
  type AwarenessChange,
  isLocalOrigin,
  RemoteOrigin,
  SNAPSHOT_ORIGIN,
  SWEEP_ORIGIN,
} from "./yjsSharedDoc.js";

export interface AwarenessRelayOptions {
  logger: Logger;
  ownInstanceId: string;
  maxMessageBytes: number;
  /** States of an instance not heard from for this long are removed. */
  awarenessTimeoutMs: number;
  publish: (room: RoomReplica, update: Uint8Array) => void;
}

/**
 * Relays cursors and selections between instances. Each instance's clients renew their state
 * at least every 15 s, so an instance silent for awarenessTimeoutMs has vanished and its
 * clients' states are removed here.
 */
export class AwarenessRelay {
  private readonly options: AwarenessRelayOptions;
  private readonly tracked = new Set<RoomReplica>();
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(options: AwarenessRelayOptions) {
    this.options = options;
  }

  /** Never throws: it runs inside the shared subscriber's message callback. */
  onMessage(room: RoomReplica, message: Buffer): void {
    try {
      const frame = decodeFrame(message);
      if (!frame || frame.kind !== FrameKind.Awareness) {
        this.reject(room, "invalid_frame", message.byteLength);
        return;
      }
      if (frame.instanceId === this.options.ownInstanceId) return;
      if (frame.body.byteLength > this.options.maxMessageBytes) {
        this.reject(room, "message_too_large", frame.body.byteLength);
        return;
      }
      awarenessProtocol.applyAwarenessUpdate(
        room.doc.awareness,
        frame.body,
        new RemoteOrigin(frame.instanceId),
      );
    } catch {
      this.reject(room, "invalid_awareness_update", message.byteLength);
    }
  }

  /** Publishes changes made by local clients and records which instance owns remote states. */
  onChange(room: RoomReplica, change: AwarenessChange, update: Uint8Array, origin: unknown): void {
    if (isLocalOrigin(origin)) {
      this.options.publish(room, update);
      return;
    }
    if (
      !(origin instanceof RemoteOrigin) ||
      origin === SNAPSHOT_ORIGIN ||
      origin === SWEEP_ORIGIN
    ) {
      return;
    }
    this.track(room, origin.instanceId, change);
  }

  /** Sends the states of this instance's clients, for an instance that just loaded the room. */
  publishLocalStates(room: RoomReplica): void {
    const clientIds = room.doc.localAwarenessClients();
    if (clientIds.length === 0) return;
    this.options.publish(
      room,
      awarenessProtocol.encodeAwarenessUpdate(room.doc.awareness, clientIds),
    );
  }

  forget(room: RoomReplica): void {
    room.remoteAwareness.clear();
    this.tracked.delete(room);
    this.stopSweepIfIdle();
  }

  close(): void {
    this.tracked.clear();
    this.stopSweepIfIdle();
  }

  trackedInstanceCount(): number {
    let count = 0;
    for (const room of this.tracked) count += room.remoteAwareness.size;
    return count;
  }

  hasTimer(): boolean {
    return this.sweepTimer !== undefined;
  }

  private track(room: RoomReplica, instanceId: string, change: AwarenessChange): void {
    const entry = room.remoteAwareness.get(instanceId) ?? {
      clientIds: new Set<number>(),
      heardAt: Date.now(),
    };
    for (const clientId of change.added.concat(change.updated)) entry.clientIds.add(clientId);
    for (const clientId of change.removed) entry.clientIds.delete(clientId);
    entry.heardAt = Date.now();
    if (entry.clientIds.size === 0) {
      room.remoteAwareness.delete(instanceId);
    } else {
      room.remoteAwareness.set(instanceId, entry);
    }
    if (room.remoteAwareness.size === 0) {
      this.tracked.delete(room);
      this.stopSweepIfIdle();
      return;
    }
    this.tracked.add(room);
    this.startSweep();
  }

  private startSweep(): void {
    if (this.sweepTimer) return;
    const intervalMs = Math.max(10, Math.floor(this.options.awarenessTimeoutMs / 3));
    this.sweepTimer = setInterval(() => this.sweep(), intervalMs);
    this.sweepTimer.unref();
  }

  private stopSweepIfIdle(): void {
    if (this.tracked.size > 0 || !this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  private sweep(): void {
    const cutoff = Date.now() - this.options.awarenessTimeoutMs;
    for (const room of [...this.tracked]) {
      for (const [instanceId, entry] of room.remoteAwareness) {
        if (entry.heardAt > cutoff) continue;
        room.remoteAwareness.delete(instanceId);
        // A client that moved to this instance keeps its id; its state is live again.
        const local = new Set(room.doc.localAwarenessClients());
        const stale = [...entry.clientIds].filter((clientId) => !local.has(clientId));
        awarenessProtocol.removeAwarenessStates(room.doc.awareness, stale, SWEEP_ORIGIN);
      }
      if (room.remoteAwareness.size === 0) this.tracked.delete(room);
    }
    this.stopSweepIfIdle();
  }

  private reject(room: RoomReplica, reason: string, sizeBytes: number): void {
    this.options.logger.warn(
      {
        event: "yjs_remote_message_rejected",
        ...roomCodeLogFields(room.code),
        channel: "awareness",
        reason,
        size_bytes: sizeBytes,
      },
      "Rejected a Yjs awareness message from Redis",
    );
  }
}

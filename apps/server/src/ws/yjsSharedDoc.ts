import * as encoding from "lib0/encoding";
import type { RawData, WebSocket } from "ws";
import * as awarenessProtocol from "y-protocols/awareness.js";
import * as syncProtocol from "y-protocols/sync.js";
import * as Y from "yjs";

export const messageSync = 0;
export const messageAwareness = 1;
const wsReadyStateConnecting = 0;
const wsReadyStateOpen = 1;

/** Origin of changes that came from Redis; they are never published again. */
export class RemoteOrigin {
  constructor(readonly instanceId: string) {}
}

export const SNAPSHOT_ORIGIN = new RemoteOrigin("snapshot");
export const SWEEP_ORIGIN = new RemoteOrigin("sweep");

export interface AwarenessChange {
  readonly added: number[];
  readonly updated: number[];
  readonly removed: number[];
}

export interface SharedDocEvents {
  onUpdate(doc: WSSharedDoc, update: Uint8Array, origin: unknown): void;
  onAwareness(doc: WSSharedDoc, change: AwarenessChange, update: Uint8Array, origin: unknown): void;
  onConnsEmpty(doc: WSSharedDoc): void;
}

/** True for changes made on this instance: by a local client or by server code. */
export function isLocalOrigin(origin: unknown): boolean {
  // y-protocols removes stale states itself with the "timeout" origin.
  return !(origin instanceof RemoteOrigin) && origin !== "timeout";
}

/** A room's document on this instance, with the WebSocket clients connected here. */
export class WSSharedDoc extends Y.Doc {
  readonly name: string;
  readonly conns = new Map<WebSocket, Set<number>>();
  readonly awareness: awarenessProtocol.Awareness;
  readonly events: SharedDocEvents;

  constructor(name: string, events: SharedDocEvents) {
    super();
    this.name = name;
    this.events = events;
    this.awareness = new awarenessProtocol.Awareness(this);
    this.awareness.setLocalState(null);
    this.awareness.on("update", (change: AwarenessChange, origin: unknown) =>
      this.onAwarenessUpdate(change, origin),
    );
    this.on("update", (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageSync);
      syncProtocol.writeUpdate(encoder, update);
      this.broadcast(encoding.toUint8Array(encoder));
      this.events.onUpdate(this, update, origin);
    });
  }

  private onAwarenessUpdate(change: AwarenessChange, origin: unknown): void {
    const controlledIds = this.conns.get(origin as WebSocket);
    if (controlledIds) {
      for (const clientId of change.added) controlledIds.add(clientId);
      for (const clientId of change.removed) controlledIds.delete(clientId);
    }
    const changedClients = change.added.concat(change.updated, change.removed);
    const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageAwareness);
    encoding.writeVarUint8Array(encoder, update);
    this.broadcast(encoding.toUint8Array(encoder));
    this.events.onAwareness(this, change, update, origin);
  }

  /** Client ids whose awareness state a local client controls. */
  localAwarenessClients(): number[] {
    const ids: number[] = [];
    for (const controlled of this.conns.values()) ids.push(...controlled);
    return ids.filter((id) => this.awareness.getStates().has(id));
  }

  private broadcast(message: Uint8Array): void {
    for (const conn of this.conns.keys()) {
      send(this, conn, message);
    }
  }
}

export function closeConn(doc: WSSharedDoc, conn: WebSocket, code?: number, reason?: string): void {
  const controlledIds = doc.conns.get(conn);
  if (controlledIds) {
    doc.conns.delete(conn);
    awarenessProtocol.removeAwarenessStates(doc.awareness, Array.from(controlledIds), null);
    if (doc.conns.size === 0) doc.events.onConnsEmpty(doc);
  }
  if (conn.readyState === wsReadyStateConnecting || conn.readyState === wsReadyStateOpen) {
    conn.close(code, reason);
  }
}

function send(doc: WSSharedDoc, conn: WebSocket, message: Uint8Array): void {
  if (conn.readyState !== wsReadyStateConnecting && conn.readyState !== wsReadyStateOpen) {
    closeConn(doc, conn);
    return;
  }

  try {
    conn.send(message, {}, (error) => {
      if (error) {
        closeConn(doc, conn);
      }
    });
  } catch {
    closeConn(doc, conn);
  }
}

export function toUint8Array(message: RawData): Uint8Array {
  if (message instanceof ArrayBuffer) {
    return new Uint8Array(message);
  }

  if (Array.isArray(message)) {
    return Buffer.concat(message).subarray();
  }

  if (typeof message === "string") {
    return new TextEncoder().encode(message);
  }

  return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

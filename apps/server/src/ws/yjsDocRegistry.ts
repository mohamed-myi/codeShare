import type { Logger } from "pino";
import type { WebSocket } from "ws";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import { type DocLease, DocUnavailableError } from "./roomDocs.js";
import {
  type CreateReplication,
  type DocReplication,
  DocTooLargeError,
  type ReplicationInspection,
} from "./yjsReplication.js";
import { closeConn, type SharedDocEvents, WSSharedDoc } from "./yjsSharedDoc.js";

const wsReadyStateOpen = 1;
const DEFAULT_IDLE_UNLOAD_MS = 10_000;

export type RoomDestroySource = (listener: (roomCode: string) => void) => () => void;

export interface YjsDocRegistryOptions {
  logger: Logger;
  createReplication: CreateReplication;
  /** Room destroy events for this instance. */
  onRoomDestroy: RoomDestroySource;
  /** Idle time before a doc with no clients or leases is freed, when replication keeps it. */
  idleUnloadMs?: number;
}

export interface RegistryInspection {
  readonly docs: number;
  readonly connections: number;
  readonly leases: number;
  readonly idleTimers: number;
  readonly teardowns: number;
  readonly replication: ReplicationInspection;
}

interface DocEntry {
  readonly doc: WSSharedDoc;
  ready: Promise<void>;
  leases: number;
  idleTimer: NodeJS.Timeout | undefined;
  /** Idle saves rejected for size since the last save that worked. Reconnects keep it. */
  oversizedSaves: number;
}

const MAX_OVERSIZED_IDLE_SAVES = 3;

/** The room docs this instance serves, loaded on demand and freed when idle or destroyed. */
export class YjsDocRegistry {
  private readonly entries = new Map<string, DocEntry>();
  private readonly teardowns = new Map<string, Promise<void>>();
  private readonly logger: Logger;
  private readonly replication: DocReplication;
  private readonly idleUnloadMs: number;
  private readonly stopRoomDestroy: () => void;
  private readonly docEvents: SharedDocEvents;
  private closePromise: Promise<void> | undefined;

  constructor(options: YjsDocRegistryOptions) {
    this.logger = options.logger;
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS;
    this.replication = options.createReplication({ dropDoc: (code) => this.dropDoc(code) });
    this.docEvents = {
      onUpdate: (doc, update, origin) => this.replication.onUpdate(doc, update, origin),
      onAwareness: (doc, change, update, origin) =>
        this.replication.onAwareness(doc, change, update, origin),
      onConnsEmpty: (doc) => this.onConnsEmpty(doc),
    };
    this.stopRoomDestroy = options.onRoomDestroy((code) => this.destroyDoc(code));
  }

  /** The doc loaded on this instance, if any. Server code reads through loadDoc. */
  findDoc(roomCode: string): WSSharedDoc | undefined {
    return this.entries.get(roomCode)?.doc;
  }

  docCount(): number {
    return this.entries.size;
  }

  async loadDoc(roomCode: string): Promise<WSSharedDoc> {
    const entry = await this.ensureLoaded(roomCode);
    this.scheduleIdleCheck(entry);
    return entry.doc;
  }

  async retainDoc(roomCode: string): Promise<DocLease> {
    return this.lease(await this.ensureLoaded(roomCode));
  }

  private lease(entry: DocEntry): DocLease {
    entry.leases += 1;
    this.cancelIdleCheck(entry);
    let isReleased = false;
    return {
      doc: entry.doc,
      release: () => {
        if (isReleased) return;
        isReleased = true;
        entry.leases -= 1;
        this.scheduleIdleCheck(entry);
      },
    };
  }

  async replaceText(roomCode: string, text: string): Promise<void> {
    const entry = await this.ensureLoaded(roomCode);
    const lease = this.lease(entry);
    const doc = entry.doc;
    try {
      await this.replication.replaceText(doc, () => {
        const ytext = doc.getText("monaco");
        // One transaction, so other instances never see the text half replaced.
        doc.transact(() => {
          ytext.delete(0, ytext.length);
          if (text) ytext.insert(0, text);
        });
      });
    } finally {
      lease.release();
    }
  }

  /** Resolves undefined when the socket closed during the load. */
  async addConnection(roomCode: string, conn: WebSocket): Promise<WSSharedDoc | undefined> {
    const entry = await this.ensureLoaded(roomCode);
    if (conn.readyState !== wsReadyStateOpen) {
      this.scheduleIdleCheck(entry);
      return undefined;
    }
    this.cancelIdleCheck(entry);
    entry.doc.conns.set(conn, new Set());
    return entry.doc;
  }

  /** The room ended: frees the doc here and removes the shared state for every instance. */
  destroyDoc(roomCode: string): void {
    const entry = this.entries.get(roomCode);
    if (entry) this.teardown(entry);
    if (this.closePromise) return;
    void this.replication.destroy(roomCode);
  }

  /** Flushes and frees every doc. Safe to call more than once. */
  /** Rooms with at least 1 editor connected to this instance. */
  roomsWithConnections(): string[] {
    return [...this.entries].filter(([, entry]) => entry.doc.conns.size > 0).map(([code]) => code);
  }

  close(): Promise<void> {
    this.closePromise ??= this.closeAll();
    return this.closePromise;
  }

  /** Test-only view of internal state. */
  inspect(): RegistryInspection {
    const entries = [...this.entries.values()];
    return {
      docs: entries.length,
      connections: entries.reduce((sum, entry) => sum + entry.doc.conns.size, 0),
      leases: entries.reduce((sum, entry) => sum + entry.leases, 0),
      idleTimers: entries.filter((entry) => entry.idleTimer !== undefined).length,
      teardowns: this.teardowns.size,
      replication: this.replication.inspect(),
    };
  }

  private async ensureLoaded(roomCode: string): Promise<DocEntry> {
    if (this.closePromise) throw new DocUnavailableError("registry_closed");
    await this.teardowns.get(roomCode);
    const entry = this.entries.get(roomCode) ?? this.openEntry(roomCode);
    await entry.ready;
    if (this.entries.get(roomCode) !== entry) throw new DocUnavailableError("room_destroyed");
    return entry;
  }

  private openEntry(roomCode: string): DocEntry {
    const doc = new WSSharedDoc(roomCode, this.docEvents);
    const entry: DocEntry = {
      doc,
      ready: Promise.resolve(),
      leases: 0,
      idleTimer: undefined,
      oversizedSaves: 0,
    };
    entry.ready = this.replication.attach(doc).catch((error: unknown) => {
      this.logger.warn(
        {
          event: "yjs_doc_load_failed",
          ...roomCodeLogFields(roomCode),
          ...redisErrorLogFields(error),
        },
        "Yjs document could not be loaded",
      );
      if (this.entries.get(roomCode) === entry) this.entries.delete(roomCode);
      this.freeDoc(doc);
      throw new DocUnavailableError("load_failed", { cause: error });
    });
    this.entries.set(roomCode, entry);
    return entry;
  }

  private onConnsEmpty(doc: WSSharedDoc): void {
    const entry = this.entries.get(doc.name);
    if (!entry || entry.doc !== doc) return;
    this.replication.flush(doc, "if_dirty").then(
      () => {
        entry.oversizedSaves = 0;
      },
      () => undefined,
    );
    this.scheduleIdleCheck(entry);
  }

  private isIdle(entry: DocEntry): boolean {
    return (
      this.entries.get(entry.doc.name) === entry && entry.doc.conns.size === 0 && entry.leases === 0
    );
  }

  private scheduleIdleCheck(entry: DocEntry): void {
    if (!this.replication.persistsDocs || entry.idleTimer || !this.isIdle(entry)) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      void this.unloadIfIdle(entry);
    }, this.idleUnloadMs);
    entry.idleTimer.unref();
  }

  private cancelIdleCheck(entry: DocEntry): void {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  private async unloadIfIdle(entry: DocEntry): Promise<void> {
    if (!this.isIdle(entry)) return;
    try {
      // Always write, so an expired snapshot is recreated before the doc is freed.
      await this.replication.flush(entry.doc, "always");
    } catch (error) {
      if (this.shouldDropOversized(entry, error)) {
        if (this.isIdle(entry)) this.teardown(entry);
        return;
      }
      this.scheduleIdleCheck(entry);
      return;
    }
    if (this.isIdle(entry)) this.teardown(entry);
  }

  /** An idle doc that can never be saved would pin memory, so it's freed after a few tries. */
  private shouldDropOversized(entry: DocEntry, error: unknown): boolean {
    if (!(error instanceof DocTooLargeError)) return false;
    entry.oversizedSaves += 1;
    if (entry.oversizedSaves < MAX_OVERSIZED_IDLE_SAVES) return false;
    this.logger.error(
      {
        event: "yjs_oversized_doc_dropped",
        ...roomCodeLogFields(entry.doc.name),
        size_bytes: error.sizeBytes,
      },
      "Freed an idle Yjs doc over the size limit; its unsaved edits are lost",
    );
    return true;
  }

  private dropDoc(roomCode: string): void {
    const entry = this.entries.get(roomCode);
    if (entry) this.teardown(entry);
  }

  /** Removes the entry now; detaches and frees the doc once its load has settled. */
  private teardown(entry: DocEntry): void {
    const roomCode = entry.doc.name;
    if (this.entries.get(roomCode) === entry) this.entries.delete(roomCode);
    this.cancelIdleCheck(entry);
    for (const conn of Array.from(entry.doc.conns.keys())) closeConn(entry.doc, conn);
    const done = entry.ready.then(
      () => {
        this.replication.detach(entry.doc);
        this.freeDoc(entry.doc);
      },
      () => undefined,
    );
    const tracked = done.finally(() => {
      if (this.teardowns.get(roomCode) === tracked) this.teardowns.delete(roomCode);
    });
    this.teardowns.set(roomCode, tracked);
  }

  private freeDoc(doc: WSSharedDoc): void {
    doc.awareness.destroy();
    doc.destroy();
  }

  private async closeAll(): Promise<void> {
    this.stopRoomDestroy();
    const entries = [...this.entries.values()];
    for (const entry of entries) {
      for (const conn of Array.from(entry.doc.conns.keys())) closeConn(entry.doc, conn);
    }
    await Promise.all(entries.map((entry) => this.flushOnClose(entry)));
    for (const entry of entries) this.teardown(entry);
    await Promise.all([...this.teardowns.values()]);
    this.replication.close();
  }

  private async flushOnClose(entry: DocEntry): Promise<void> {
    try {
      await entry.ready;
      await this.replication.flush(entry.doc, "always");
    } catch {
      // The load or the save already logged why.
    }
  }
}

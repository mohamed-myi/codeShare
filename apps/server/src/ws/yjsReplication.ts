import type { AwarenessChange, WSSharedDoc } from "./yjsSharedDoc.js";

/** What a replication may ask of the registry that owns the docs. */
export interface ReplicationHost {
  /** Frees the local doc because another instance destroyed the room. */
  dropDoc(roomCode: string): void;
}

export type FlushMode = "if_dirty" | "always";

/** A flush rejects with this when the merged doc is over the size limit. */
export class DocTooLargeError extends Error {
  override readonly name = "DocTooLargeError";

  constructor(readonly sizeBytes: number) {
    super("Yjs document is over the size limit");
  }
}

export interface ReplicationInspection {
  readonly rooms: number;
  readonly listeners: number;
  readonly saveTimers: number;
  readonly pendingSyncs: number;
  readonly remoteAwarenessInstances: number;
  readonly backgroundTimers: number;
}

/** Keeps each room's doc on this instance in step with the other instances. */
export interface DocReplication {
  /** True when an idle doc can be freed, because its state is kept outside this process. */
  readonly persistsDocs: boolean;
  /** Prepares a new doc: once this resolves the doc holds the room's current content. */
  attach(doc: WSSharedDoc): Promise<void>;
  /** Saves the doc's state. Rejects if it couldn't be saved. */
  flush(doc: WSSharedDoc, mode: FlushMode): Promise<void>;
  /** Stops replicating a doc that is being freed. Doesn't save. */
  detach(doc: WSSharedDoc): void;
  onUpdate(doc: WSSharedDoc, update: Uint8Array, origin: unknown): void;
  onAwareness(doc: WSSharedDoc, change: AwarenessChange, update: Uint8Array, origin: unknown): void;
  /** Runs `write` so that no other instance replaces the room's text at the same time. */
  replaceText(doc: WSSharedDoc, write: () => void): Promise<void>;
  /** Deletes the room's shared state and tells other instances to drop their doc. */
  destroy(roomCode: string): Promise<void>;
  close(): void;
  inspect(): ReplicationInspection;
}

export type CreateReplication = (host: ReplicationHost) => DocReplication;

const EMPTY_INSPECTION: ReplicationInspection = {
  rooms: 0,
  listeners: 0,
  saveTimers: 0,
  pendingSyncs: 0,
  remoteAwarenessInstances: 0,
  backgroundTimers: 0,
};

/** One instance only: the doc in memory is the only copy, so it is never freed while idle. */
export const createMemoryReplication: CreateReplication = () => ({
  persistsDocs: false,
  attach: async () => undefined,
  flush: async () => undefined,
  detach: () => undefined,
  onUpdate: () => undefined,
  onAwareness: () => undefined,
  replaceText: async (_doc, write) => write(),
  destroy: async () => undefined,
  close: () => undefined,
  inspect: () => EMPTY_INSPECTION,
});

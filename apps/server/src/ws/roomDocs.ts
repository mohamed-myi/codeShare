import * as Y from "yjs";

export interface DocLease {
  readonly doc: Y.Doc;
  /** Lets this instance free the doc once nothing else uses it. Safe to call twice. */
  release(): void;
}

/** Server-side access to room documents. Every instance sees the same content. */
export interface RoomDocs {
  /** The room's current document. Rejects with DocUnavailableError when it can't be loaded. */
  loadDoc: (roomCode: string) => Promise<Y.Doc>;
  /** Like loadDoc, and keeps the document loaded on this instance until the lease is released. */
  retainDoc: (roomCode: string) => Promise<DocLease>;
  /** Replaces the editor text in one write. Only one instance replaces a room's text at a time. */
  replaceText: (roomCode: string, text: string) => Promise<void>;
}

export type DocUnavailableReason =
  | "room_not_found"
  | "room_destroyed"
  | "registry_closed"
  | "load_failed"
  | "lease_unavailable";

export class DocUnavailableError extends Error {
  override readonly name = "DocUnavailableError";
  readonly reason: DocUnavailableReason;

  constructor(reason: DocUnavailableReason, options?: { cause?: unknown }) {
    super("The shared editor is unavailable. Try again.", options);
    this.reason = reason;
  }
}

/** For servers without a Yjs endpoint: every room reads as empty and writes go nowhere. */
export const emptyRoomDocs: RoomDocs = {
  loadDoc: async () => new Y.Doc(),
  retainDoc: async () => ({ doc: new Y.Doc(), release: () => undefined }),
  replaceText: async () => undefined,
};

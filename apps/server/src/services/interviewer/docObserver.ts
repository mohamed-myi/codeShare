import type { Logger } from "pino";
import type * as Y from "yjs";
import { roomCodeLogFields } from "../../lib/logger.js";
import { type DocLease, DocUnavailableError } from "../../ws/roomDocs.js";
import type { EditEvent } from "./triggerEngine.js";

export interface DocObserverOptions {
  roomCode: string;
  /** Keeps the room's doc loaded on this instance while the agent observes it. */
  retainDoc: (roomCode: string) => Promise<DocLease>;
  logger: Logger;
  now: () => number;
  onEdit: (edit: EditEvent) => void;
}

/** Watches the room's shared Yjs document and turns its changes into edit signals. */
export class DocObserver {
  private readonly options: DocObserverOptions;
  private observedDoc: Y.Doc | null = null;
  private lease: DocLease | null = null;
  private request: Promise<void> | null = null;
  private previousCode = "";
  private isClosed = false;
  private readonly onUpdate = () => this.recordChange();

  constructor(options: DocObserverOptions) {
    this.options = options;
  }

  attachIfNeeded(): void {
    if (this.observedDoc || this.request || this.isClosed) {
      return;
    }
    const { roomCode, logger } = this.options;
    this.request = this.options.retainDoc(roomCode).then(
      (lease) => {
        this.request = null;
        if (this.isClosed || this.observedDoc) {
          lease.release();
          return;
        }
        this.lease = lease;
        this.observedDoc = lease.doc;
        this.previousCode = lease.doc.getText("monaco").toString();
        lease.doc.on("update", this.onUpdate);
      },
      (error: unknown) => {
        this.request = null;
        logger.warn(
          { event: "interviewer_doc_load_failed", err: error, ...roomCodeLogFields(roomCode) },
          "Interviewer could not load the room's code; it retries on the next tick",
        );
      },
    );
  }

  detach(): void {
    if (this.observedDoc) {
      this.observedDoc.off("update", this.onUpdate);
      this.observedDoc = null;
    }
    this.lease?.release();
    this.lease = null;
    this.previousCode = "";
  }

  close(): void {
    this.isClosed = true;
    this.detach();
  }

  /** Waits for a pending load, so a prompt never gets empty code by mistake. */
  async currentCode(): Promise<string> {
    if (!this.observedDoc) {
      this.attachIfNeeded();
      await this.request;
    }
    if (!this.observedDoc) throw new DocUnavailableError("load_failed");
    return this.observedDoc.getText("monaco").toString();
  }

  private recordChange(): void {
    if (!this.observedDoc || this.isClosed) {
      return;
    }
    const code = this.observedDoc.getText("monaco").toString();
    const sizeDelta = code.length - this.previousCode.length;

    let firstDiff = 0;
    const minLength = Math.min(code.length, this.previousCode.length);
    while (firstDiff < minLength && code[firstDiff] === this.previousCode[firstDiff]) {
      firstDiff += 1;
    }
    let line = 1;
    for (let i = 0; i < firstDiff; i++) {
      if (code[i] === "\n") {
        line += 1;
      }
    }

    this.previousCode = code;
    this.options.onEdit({ at: this.options.now(), sizeDelta, line });
  }
}

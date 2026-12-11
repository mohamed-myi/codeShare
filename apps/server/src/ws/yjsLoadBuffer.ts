import type { RawData } from "ws";
import { toUint8Array } from "./yjsSharedDoc.js";

export interface LoadBufferLimits {
  maxMessages: number;
  maxBytes: number;
}

/** Holds a client's messages while its room loads, up to fixed limits. */
export class LoadBuffer {
  private readonly limits: LoadBufferLimits;
  private messages: Uint8Array[] = [];
  private bytes = 0;

  constructor(limits: LoadBufferLimits) {
    this.limits = limits;
  }

  /** Returns false, and keeps nothing more, once a limit would be passed. */
  push(message: RawData): boolean {
    const bytes = toUint8Array(message);
    if (
      this.messages.length + 1 > this.limits.maxMessages ||
      this.bytes + bytes.byteLength > this.limits.maxBytes
    ) {
      return false;
    }
    this.messages.push(bytes);
    this.bytes += bytes.byteLength;
    return true;
  }

  /** Returns the held messages in arrival order and empties the buffer. */
  drain(): Uint8Array[] {
    const messages = this.messages;
    this.messages = [];
    this.bytes = 0;
    return messages;
  }
}

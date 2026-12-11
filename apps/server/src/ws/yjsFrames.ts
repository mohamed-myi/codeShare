import { randomBytes } from "node:crypto";

/** Message kinds sent between instances on a room's Yjs channels. */
export const FrameKind = {
  /** A Yjs update made on the sending instance. */
  Update: 0,
  /** Body: nonce + state vector. Every other instance answers with a SyncReply. */
  SyncRequest: 1,
  /** Body: nonce + the update the requester is missing. */
  SyncReply: 2,
  /** The room was destroyed; receivers drop their doc. */
  Destroy: 3,
  /** A y-protocols awareness update. */
  Awareness: 4,
} as const;
export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

export interface Frame {
  readonly kind: FrameKind;
  /** Hex id of the sending instance. */
  readonly instanceId: string;
  readonly body: Uint8Array;
}

export interface NoncedBody {
  /** Hex form, for lookups. */
  readonly nonce: string;
  readonly nonceBytes: Uint8Array;
  readonly payload: Uint8Array;
}

export const INSTANCE_ID_BYTES = 16;
const NONCE_BYTES = 16;
const HEADER_BYTES = 1 + INSTANCE_ID_BYTES;
const KINDS = new Set<number>(Object.values(FrameKind));

export function newInstanceId(): Buffer {
  return randomBytes(INSTANCE_ID_BYTES);
}

export function newNonce(): Buffer {
  return randomBytes(NONCE_BYTES);
}

/** Layout: kind (1 byte), sender instance id (16 bytes), body. */
export function encodeFrame(kind: FrameKind, instanceId: Uint8Array, body: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_BYTES + body.byteLength);
  frame[0] = kind;
  frame.set(instanceId, 1);
  frame.set(body, HEADER_BYTES);
  return frame;
}

/** Returns null for a frame that is too short or has an unknown kind. */
export function decodeFrame(message: Uint8Array): Frame | null {
  if (message.byteLength < HEADER_BYTES) return null;
  const kind = message[0];
  if (kind === undefined || !KINDS.has(kind)) return null;
  const header = Buffer.from(message.buffer, message.byteOffset, HEADER_BYTES);
  return {
    kind: kind as FrameKind,
    instanceId: header.subarray(1).toString("hex"),
    body: message.subarray(HEADER_BYTES),
  };
}

export function encodeNonced(nonce: Uint8Array, payload: Uint8Array): Uint8Array {
  const body = new Uint8Array(NONCE_BYTES + payload.byteLength);
  body.set(nonce, 0);
  body.set(payload, NONCE_BYTES);
  return body;
}

export function decodeNonced(body: Uint8Array): NoncedBody | null {
  if (body.byteLength < NONCE_BYTES) return null;
  const nonceBytes = body.subarray(0, NONCE_BYTES);
  const nonce = Buffer.from(nonceBytes.buffer, nonceBytes.byteOffset, NONCE_BYTES).toString("hex");
  return { nonce, nonceBytes, payload: body.subarray(NONCE_BYTES) };
}

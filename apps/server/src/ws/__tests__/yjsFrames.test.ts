import { describe, expect, it } from "vitest";
import {
  decodeFrame,
  decodeNonced,
  encodeFrame,
  encodeNonced,
  FrameKind,
  newInstanceId,
  newNonce,
} from "../yjsFrames.js";
import { LoadBuffer } from "../yjsLoadBuffer.js";

const HIGH_BYTES = Uint8Array.from([0x00, 0x7f, 0x80, 0xc3, 0xa9, 0xff]);

/** A plain Uint8Array copy, so a Buffer view compares by its bytes. */
function bytesOf(view: Uint8Array | undefined): Uint8Array {
  return Uint8Array.from(view ?? []);
}

describe("Yjs frames", () => {
  it("round-trips the kind, sender and body, including bytes above 0x7f", () => {
    const instanceId = newInstanceId();
    const frame = decodeFrame(encodeFrame(FrameKind.Update, instanceId, HIGH_BYTES));

    expect(frame?.kind).toBe(FrameKind.Update);
    expect(frame?.instanceId).toBe(instanceId.toString("hex"));
    expect(bytesOf(frame?.body)).toEqual(HIGH_BYTES);
  });

  it("reads a frame that sits inside a larger buffer", () => {
    const encoded = encodeFrame(FrameKind.Awareness, newInstanceId(), HIGH_BYTES);
    const pool = Buffer.alloc(encoded.byteLength + 7);
    encoded.copy(pool, 7);

    expect(bytesOf(decodeFrame(pool.subarray(7))?.body)).toEqual(HIGH_BYTES);
  });

  it("rejects frames that are too short or have an unknown kind", () => {
    expect(decodeFrame(Uint8Array.from([FrameKind.Update, 1, 2]))).toBeNull();
    const unknownKind = encodeFrame(FrameKind.Update, newInstanceId(), HIGH_BYTES);
    unknownKind[0] = 99;
    expect(decodeFrame(unknownKind)).toBeNull();
  });

  it("round-trips a nonce with its payload and rejects a body shorter than a nonce", () => {
    const nonce = newNonce();
    const decoded = decodeNonced(encodeNonced(nonce, HIGH_BYTES));

    expect(decoded?.nonce).toBe(nonce.toString("hex"));
    expect(decoded?.payload).toEqual(HIGH_BYTES);
    expect(decodeNonced(Uint8Array.from([1, 2, 3]))).toBeNull();
  });
});

describe("LoadBuffer", () => {
  it("returns held messages in arrival order and empties itself", () => {
    const buffer = new LoadBuffer({ maxMessages: 3, maxBytes: 100 });
    buffer.push(Buffer.from([1]));
    buffer.push(Buffer.from([2, 3]));

    expect(buffer.drain()).toEqual([Uint8Array.from([1]), Uint8Array.from([2, 3])]);
    expect(buffer.drain()).toEqual([]);
  });

  it("refuses a message past the count limit", () => {
    const buffer = new LoadBuffer({ maxMessages: 2, maxBytes: 100 });

    expect(buffer.push(Buffer.from([1]))).toBe(true);
    expect(buffer.push(Buffer.from([2]))).toBe(true);
    expect(buffer.push(Buffer.from([3]))).toBe(false);
    expect(buffer.drain()).toHaveLength(2);
  });

  it("refuses a message past the byte limit", () => {
    const buffer = new LoadBuffer({ maxMessages: 10, maxBytes: 4 });

    expect(buffer.push(Buffer.alloc(3))).toBe(true);
    expect(buffer.push(Buffer.alloc(2))).toBe(false);
    expect(buffer.push(Buffer.alloc(1))).toBe(true);
  });
});

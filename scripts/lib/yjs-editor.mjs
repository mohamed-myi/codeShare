// @ts-check
import { createRequire } from "node:module";
import { waitUntil } from "./wait.mjs";

// Root has no client libraries; load-tests has them. All via require, so there is 1 Yjs copy.
const requireClient = createRequire(new URL("../../load-tests/package.json", import.meta.url));
const WebSocket = requireClient("ws");
const Y = requireClient("yjs");
const syncProtocol = requireClient("y-protocols/sync");
const encoding = requireClient("lib0/encoding");
const decoding = requireClient("lib0/decoding");

const MESSAGE_SYNC = 0;
const SYNC_STEP_2 = 1;
const TEXT_NAME = "monaco";
const REMOTE = Symbol("remote");

/**
 * @typedef {{
 *   text: () => string,
 *   append: (value: string) => void,
 *   isClosed: () => boolean,
 *   close: () => void,
 * }} YjsEditor
 */

/**
 * Opens the room's editor over /ws/yjs with a fresh document and waits for the first sync.
 * @param {{serverUrl: string, roomCode: string, token: string, origin: string, signal: AbortSignal}} options
 * @returns {Promise<YjsEditor>}
 */
export async function openYjsEditor({ serverUrl, roomCode, token, origin, signal }) {
  const doc = new Y.Doc();
  const url = `${serverUrl.replace(/^http/, "ws")}/ws/yjs/${roomCode}?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(url, { headers: { origin } });
  ws.binaryType = "arraybuffer";
  const state = { isSynced: false, isClosed: false, error: "" };
  ws.on("open", () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, doc);
    ws.send(encoding.toUint8Array(encoder));
  });
  ws.on("message", (/** @type {ArrayBuffer} */ data) => {
    if (readSyncMessage(ws, doc, new Uint8Array(data)) === SYNC_STEP_2) state.isSynced = true;
  });
  ws.on("error", (/** @type {Error} */ error) => {
    state.error = error.message;
  });
  ws.on("close", () => {
    state.isClosed = true;
  });
  doc.on("update", (/** @type {Uint8Array} */ update, /** @type {unknown} */ source) => {
    if (source === REMOTE || ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  });
  const close = () => {
    ws.terminate();
    doc.destroy();
  };
  try {
    await waitUntil(
      () => {
        if (state.isClosed) throw new Error(`Editor connection closed ${state.error}`.trim());
        return state.isSynced;
      },
      { timeoutMs: 10_000, what: `the editor of ${roomCode} to sync`, signal },
    );
  } catch (error) {
    close();
    throw error;
  }
  const text = doc.getText(TEXT_NAME);
  return {
    text: () => text.toString(),
    append: (value) => text.insert(text.length, value),
    isClosed: () => state.isClosed,
    close,
  };
}

/**
 * Applies 1 sync message and answers it. Returns the sync message type, or -1 for others.
 * @param {{send: (data: Uint8Array) => void}} ws
 * @param {unknown} doc
 * @param {Uint8Array} data
 * @returns {number}
 */
function readSyncMessage(ws, doc, data) {
  const decoder = decoding.createDecoder(data);
  if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return -1;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  const type = syncProtocol.readSyncMessage(decoder, encoder, doc, REMOTE);
  if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder));
  return type;
}

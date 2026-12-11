import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Logger } from "pino";
import type { RawData, WebSocket } from "ws";
import * as awarenessProtocol from "y-protocols/awareness.js";
import * as syncProtocol from "y-protocols/sync.js";
import * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { DocUnavailableError } from "./roomDocs.js";
import type { YjsDocRegistry } from "./yjsDocRegistry.js";
import { LoadBuffer } from "./yjsLoadBuffer.js";
import {
  closeConn,
  messageAwareness,
  messageSync,
  toUint8Array,
  type WSSharedDoc,
} from "./yjsSharedDoc.js";

const pingTimeoutMs = 30_000;
/** Retryable: the room's document couldn't be loaded, so the client should reconnect later. */
export const YJS_CLOSE_TRY_AGAIN = 1013;
export const YJS_CLOSE_LOAD_BUFFER_FULL = 1008;
const LOAD_BUFFER_MAX_MESSAGES = 64;
const LOAD_BUFFER_MESSAGE_FACTOR = 4;

interface ConnectionLimits {
  maxMessageBytes: number;
  maxDocBytes: number;
}

interface ConnectionGuards {
  validateMessage?: () => Promise<boolean>;
  onMessageRejected?: () => void;
}

export interface WSConnectionOptions {
  conn: WebSocket;
  registry: YjsDocRegistry;
  logger: Logger;
  limits: ConnectionLimits;
  docName: string;
  connectionId: string;
  guards?: ConnectionGuards;
}

/** Serves one client. Its messages are held until the room's doc has loaded. */
export function setupWSConnection(options: WSConnectionOptions): void {
  const { conn, logger, limits, docName, connectionId } = options;
  const logFields = { connection_id: connectionId, ...roomCodeLogFields(docName) };
  const buffer = new LoadBuffer({
    maxMessages: LOAD_BUFFER_MAX_MESSAGES,
    maxBytes: limits.maxMessageBytes * LOAD_BUFFER_MESSAGE_FACTOR,
  });
  let doc: WSSharedDoc | undefined;
  let pingInterval: NodeJS.Timeout | undefined;
  conn.binaryType = "arraybuffer";

  conn.on("error", (err) => {
    logger.warn({ event: "yjs_websocket_error", err, ...logFields }, "Yjs websocket error");
  });
  conn.on("message", (message: RawData) => {
    if (doc) {
      void handleIncomingMessage(options, doc, toUint8Array(message));
      return;
    }
    if (conn.readyState !== conn.OPEN || buffer.push(message)) return;
    logger.warn(
      { event: "yjs_message_rejected", ...logFields, reason: "load_buffer_full" },
      "Rejected Yjs messages sent while the document was loading",
    );
    conn.close(YJS_CLOSE_LOAD_BUFFER_FULL, "Too many messages while loading");
  });
  conn.on("close", () => {
    if (doc) closeConn(doc, conn);
    clearInterval(pingInterval);
  });

  options.registry.addConnection(docName, conn).then(
    (loaded) => {
      if (!loaded) return;
      doc = loaded;
      pingInterval = startPing(conn, loaded);
      sendInitialState(conn, loaded);
      for (const message of buffer.drain()) void handleIncomingMessage(options, loaded, message);
    },
    (error: unknown) => {
      logger.warn(
        {
          event: "yjs_connection_rejected",
          ...logFields,
          reason: "document_unavailable",
          doc_reason: error instanceof DocUnavailableError ? error.reason : "unknown",
        },
        "Yjs connection closed: document could not be loaded",
      );
      conn.close(YJS_CLOSE_TRY_AGAIN, "Try again later");
    },
  );
}

async function handleIncomingMessage(
  options: WSConnectionOptions,
  doc: WSSharedDoc,
  message: Uint8Array,
): Promise<void> {
  const { conn, guards = {}, logger, limits, connectionId } = options;
  if (guards.validateMessage) {
    try {
      if (!(await guards.validateMessage())) {
        guards.onMessageRejected?.();
        return;
      }
    } catch {
      guards.onMessageRejected?.();
      return;
    }
  }

  if (message.byteLength > limits.maxMessageBytes) {
    logger.warn(
      {
        event: "yjs_message_rejected",
        connection_id: connectionId,
        ...roomCodeLogFields(doc.name),
        size_bytes: message.byteLength,
        reason: "message_too_large",
      },
      "Rejected oversized Yjs message",
    );
    conn.close(1009, "Message too large");
    return;
  }

  messageListener({ conn, doc, message, logger, maxDocBytes: limits.maxDocBytes, connectionId });
}

function startPing(conn: WebSocket, doc: WSSharedDoc): NodeJS.Timeout {
  let pongReceived = true;
  conn.on("pong", () => {
    pongReceived = true;
  });
  const pingInterval = setInterval(() => {
    if (!pongReceived || !doc.conns.has(conn)) {
      closeConn(doc, conn);
      clearInterval(pingInterval);
      return;
    }
    pongReceived = false;
    try {
      conn.ping();
    } catch {
      closeConn(doc, conn);
      clearInterval(pingInterval);
    }
  }, pingTimeoutMs);
  return pingInterval;
}

function sendInitialState(conn: WebSocket, doc: WSSharedDoc): void {
  const syncEncoder = encoding.createEncoder();
  encoding.writeVarUint(syncEncoder, messageSync);
  syncProtocol.writeSyncStep1(syncEncoder, doc);
  conn.send(encoding.toUint8Array(syncEncoder));

  const awarenessStates = doc.awareness.getStates();
  if (awarenessStates.size === 0) return;
  const awarenessEncoder = encoding.createEncoder();
  encoding.writeVarUint(awarenessEncoder, messageAwareness);
  encoding.writeVarUint8Array(
    awarenessEncoder,
    awarenessProtocol.encodeAwarenessUpdate(doc.awareness, Array.from(awarenessStates.keys())),
  );
  conn.send(encoding.toUint8Array(awarenessEncoder));
}

export function extractRoomName(url: string | undefined): string {
  if (!url) {
    return "default";
  }

  const pathname = url.split("?")[0];
  const segments = pathname.split("/").filter(Boolean);
  const roomName = segments.at(-1);
  return roomName ? normalizeRoomName(roomName) : "default";
}

export function extractToken(url: string | undefined): string | null {
  if (!url) {
    return null;
  }

  const queryStart = url.indexOf("?");
  if (queryStart === -1) {
    return null;
  }

  const params = new URLSearchParams(url.slice(queryStart));
  return params.get("token");
}

interface IncomingMessage {
  conn: WebSocket;
  doc: WSSharedDoc;
  message: Uint8Array;
  logger: Logger;
  maxDocBytes: number;
  connectionId: string;
}

function messageListener(incoming: IncomingMessage): void {
  const { conn, doc, message, logger, maxDocBytes, connectionId } = incoming;
  try {
    const encoder = encoding.createEncoder();
    const decoder = decoding.createDecoder(message);
    const messageType = decoding.readVarUint(decoder);

    switch (messageType) {
      case messageSync: {
        encoding.writeVarUint(encoder, messageSync);
        syncProtocol.readSyncMessage(decoder, encoder, doc, conn);
        if (encoding.length(encoder) > 1) {
          conn.send(encoding.toUint8Array(encoder));
        }
        break;
      }
      case messageAwareness: {
        awarenessProtocol.applyAwarenessUpdate(
          doc.awareness,
          decoding.readVarUint8Array(decoder),
          conn,
        );
        break;
      }
      default:
        break;
    }

    if (Y.encodeStateAsUpdate(doc).byteLength > maxDocBytes) {
      logger.warn(
        {
          event: "yjs_document_rejected",
          connection_id: connectionId,
          ...roomCodeLogFields(doc.name),
          reason: "document_too_large",
        },
        "Rejected oversized Yjs document state",
      );
      closeConn(doc, conn, 1009, "Document too large");
    }
  } catch (error) {
    logger.warn(
      {
        event: "yjs_message_processing_failed",
        err: error,
        connection_id: connectionId,
        ...roomCodeLogFields(doc.name),
      },
      "Failed to process Yjs websocket message",
    );
    closeConn(doc, conn, 1003, "Invalid Yjs message");
  }
}

function normalizeRoomName(roomName: string): string {
  return decodeURIComponent(roomName).trim().toLowerCase();
}

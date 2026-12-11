import http from "node:http";
import type { Duplex } from "node:stream";
import { roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server as SocketIOServer } from "socket.io";
import type { WebSocketServer } from "ws";
import { roomCodeLogFields } from "../lib/logger.js";
import { hexTokensMatch } from "../lib/tokenMatch.js";
import type { RoomStore } from "../models/RoomStore.js";
import { extractRoomName, extractToken } from "./yjsConnection.js";

export interface UpgradeRouting {
  yjsWss: WebSocketServer;
  io: SocketIOServer;
  logger: Logger;
  roomStore: Pick<RoomStore, "get">;
}

interface PendingUpgrade {
  req: http.IncomingMessage;
  socket: Duplex;
  head: Buffer;
}

type YjsAdmission = "allowed" | 401 | 503;

/**
 * Registers the HTTP upgrade listener that routes WebSocket connections
 * to either y-websocket (/ws/yjs) or Socket.io (/ws/socket).
 */
export function registerUpgradeHandler(httpServer: http.Server, routing: UpgradeRouting): void {
  httpServer.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = req.url ?? "";
    const pathname = url.split("?")[0];

    if (pathname.startsWith("/ws/yjs")) {
      void routeYjsUpgrade(routing, { req, socket, head });
    } else if (pathname.startsWith("/ws/socket")) {
      // Socket.io engine's handleUpgrade accepts IncomingMessage at runtime
      // but types require EngineRequest with _query -- safe to cast
      (
        routing.io.engine as unknown as {
          handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
        }
      ).handleUpgrade(req, socket, head);
    } else {
      routing.logger.warn(
        {
          event: "websocket_upgrade_rejected",
          pathname,
          reason: "unknown_path",
        },
        "Rejecting WebSocket upgrade for unknown path",
      );
      socket.destroy();
    }
  });
}

/** Checks the room and token before any WebSocket is accepted. */
async function routeYjsUpgrade(routing: UpgradeRouting, upgrade: PendingUpgrade): Promise<void> {
  const { req, socket, head } = upgrade;
  // A reset during the room read would otherwise be an unhandled socket error.
  const onSocketError = () => socket.destroy();
  socket.on("error", onSocketError);
  try {
    const admission = await admitYjsUpgrade(routing, req);
    if (admission !== "allowed") {
      rejectUpgrade(socket, admission);
      return;
    }
    socket.removeListener("error", onSocketError);
    routing.yjsWss.handleUpgrade(req, socket, head, (ws) => {
      routing.yjsWss.emit("connection", ws, req);
    });
  } catch (err) {
    routing.logger.error(
      { event: "websocket_upgrade_failed", err, reason: "yjs_upgrade_error" },
      "Yjs upgrade failed",
    );
    socket.destroy();
  }
}

async function admitYjsUpgrade(
  routing: UpgradeRouting,
  req: http.IncomingMessage,
): Promise<YjsAdmission> {
  const roomName = extractRoomName(req.url);
  const token = extractToken(req.url);
  const reject = (reason: string): YjsAdmission => {
    routing.logger.warn(
      { event: "yjs_connection_rejected", ...roomCodeLogFields(roomName), reason },
      "Yjs upgrade rejected: invalid or missing token",
    );
    return 401;
  };
  if (!token || !roomCodeSchema.safeParse(roomName).success) {
    return reject("invalid_or_missing_token");
  }

  try {
    const room = await routing.roomStore.get(roomName);
    // The same answer for an unknown room and a wrong token, so it doesn't reveal rooms.
    return room && hexTokensMatch(room.yjsToken, token)
      ? "allowed"
      : reject("invalid_or_missing_token");
  } catch (err) {
    routing.logger.error(
      {
        event: "yjs_connection_rejected",
        err,
        ...roomCodeLogFields(roomName),
        reason: "room_store_unavailable",
      },
      "Yjs upgrade rejected: room store unavailable",
    );
    return 503;
  }
}

function rejectUpgrade(socket: Duplex, status: 401 | 503): void {
  const retryAfter = status === 503 ? "Retry-After: 5\r\n" : "";
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n` +
      `Connection: close\r\n${retryAfter}Content-Length: 0\r\n\r\n`,
  );
}

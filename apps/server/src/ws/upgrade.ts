import http from "node:http";
import type { Duplex } from "node:stream";
import { roomCodeSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server as SocketIOServer } from "socket.io";
import type { WebSocketServer } from "ws";
import { roomCodeLogFields } from "../lib/logger.js";
import { isOriginAllowed } from "../lib/networkSecurity.js";
import { hexTokensMatch } from "../lib/tokenMatch.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { AccessService } from "../services/AccessService.js";
import { extractRoomName, extractToken } from "./yjsConnection.js";

export interface UpgradeRouting {
  phonic?: (upgrade: PendingUpgrade) => void;
  yjsWss: WebSocketServer;
  io: SocketIOServer;
  logger: Logger;
  roomStore: Pick<RoomStore, "get">;
  accessService?: Pick<AccessService, "validateCookie">;
  allowedOrigins?: readonly string[];
}

interface PendingUpgrade {
  req: http.IncomingMessage;
  socket: Duplex;
  head: Buffer;
}

type RejectStatus = 401 | 403 | 503;
type YjsAdmission = "allowed" | RejectStatus;

/**
 * Registers the HTTP upgrade listener that routes WebSocket connections
 * to either y-websocket (/ws/yjs) or Socket.io (/ws/socket).
 */
export function registerUpgradeHandler(httpServer: http.Server, routing: UpgradeRouting): void {
  httpServer.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = req.url ?? "";
    const pathname = url.split("?")[0];

    if (url === "/ws/phonic" && routing.phonic) {
      routing.phonic({ req, socket, head });
      return;
    }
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

/** Checks origin, access, room and token before any WebSocket is accepted. */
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
  // Before the room read, so a caller without access learns nothing about rooms.
  if (!(await isCallerAllowed(routing, req, roomName))) return 403;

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

async function isCallerAllowed(
  routing: UpgradeRouting,
  req: http.IncomingMessage,
  roomName: string,
): Promise<boolean> {
  const origin = req.headers.origin;
  const rejected = (reason: string, fields: Record<string, string> = {}) => {
    routing.logger.warn(
      {
        event: "yjs_connection_rejected",
        ...roomCodeLogFields(roomName),
        origin,
        reason,
        ...fields,
      },
      "Yjs upgrade rejected: origin or access not allowed",
    );
    return false;
  };
  const isOriginOk =
    routing.allowedOrigins === undefined ||
    isOriginAllowed({
      origin,
      allowedOrigins: routing.allowedOrigins,
      host: req.headers.host,
      forwardedProto: req.headers["x-forwarded-proto"],
    });
  if (!isOriginOk) return rejected("origin_not_allowed");
  if (!routing.accessService) return true;

  const validation = await routing.accessService
    .validateCookie(req.headers.cookie)
    .catch(() => ({ allowed: false as const, reason: "service_unavailable" }));
  return validation.allowed
    ? true
    : rejected("private_access_required", { access_reason: validation.reason });
}

function rejectUpgrade(socket: Duplex, status: RejectStatus): void {
  const retryAfter = status === 503 ? "Retry-After: 5\r\n" : "";
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n` +
      `Connection: close\r\n${retryAfter}Content-Length: 0\r\n\r\n`,
  );
}

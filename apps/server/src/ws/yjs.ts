import crypto from "node:crypto";
import type { Logger } from "pino";
import { WebSocketServer } from "ws";
import type * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { isOriginAllowed } from "../lib/networkSecurity.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import type { Room } from "../models/Room.js";
import { roomManager } from "../models/RoomManager.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { AccessService } from "../services/AccessService.js";
import { extractRoomName, extractToken, setupWSConnection } from "./yjsConnection.js";
import { destroyAllSharedDocs, destroySharedDoc, findSharedDoc } from "./yjsDocRegistry.js";

let roomCleanupRegistered = false;

type RoomReader = Pick<RoomStore, "get">;

interface YjsServerResult {
  wss: WebSocketServer;
  getDoc: (roomCode: string) => Y.Doc | undefined;
}

interface YjsServerOptions {
  allowedOrigins?: string[];
  maxMessageBytes?: number;
  maxDocBytes?: number;
  accessService?: AccessService;
  accessRevalidationIntervalMs?: number;
}

export function setupYjsServer(
  logger: Logger,
  roomStore: RoomReader,
  options: YjsServerOptions = {},
): YjsServerResult {
  registerRoomCleanupHook();
  const maxMessageBytes = options.maxMessageBytes ?? 32_768;
  const maxDocBytes = options.maxDocBytes ?? 65_536;
  const allowedOrigins = options.allowedOrigins;
  const accessRevalidationIntervalMs = options.accessRevalidationIntervalMs ?? 15_000;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxMessageBytes,
  });

  wss.on("close", () => {
    destroyAllSharedDocs();
  });

  wss.on("connection", async (ws, req) => {
    const roomName = extractRoomName(req.url);
    const token = extractToken(req.url);
    const origin = req.headers.origin;

    const validateAccess = async () => {
      if (!options.accessService) return { allowed: true as const };
      return options.accessService
        .validateCookie(req.headers.cookie)
        .catch(() => ({ allowed: false as const, reason: "service_unavailable" }));
    };

    const closeForAccess = (reason: string) => {
      logger.warn(
        {
          event: "yjs_connection_rejected",
          ...roomCodeLogFields(roomName),
          origin,
          reason: "private_access_required",
          access_reason: reason,
        },
        "Yjs connection rejected: private access required",
      );
      ws.close(4401, "Access required");
    };

    if (options.accessService) {
      const validation = await validateAccess();
      if (!validation.allowed) {
        closeForAccess(validation.reason);
        return;
      }
    }

    if (
      allowedOrigins !== undefined &&
      !isOriginAllowed({
        origin,
        allowedOrigins,
        host: req.headers.host,
        forwardedProto: req.headers["x-forwarded-proto"],
      })
    ) {
      logger.warn(
        {
          event: "yjs_connection_rejected",
          ...roomCodeLogFields(roomName),
          origin,
          reason: "origin_not_allowed",
        },
        "Yjs connection rejected: origin not allowed",
      );
      ws.close(4403, "Forbidden");
      return;
    }

    let room: Room | undefined;
    try {
      room = await roomStore.get(roomName);
    } catch (err) {
      logger.error(
        {
          event: "yjs_connection_rejected",
          err,
          ...roomCodeLogFields(roomName),
          reason: "room_store_unavailable",
        },
        "Yjs connection rejected: room store unavailable",
      );
      // 1013 tells the client to try again later.
      ws.close(1013, "Try again later");
      return;
    }
    if (!room || !token || room.yjsToken !== token) {
      logger.warn(
        {
          event: "yjs_connection_rejected",
          ...roomCodeLogFields(roomName),
          reason: "invalid_or_missing_token",
        },
        "Yjs connection rejected: invalid or missing token",
      );
      ws.close(4401, "Unauthorized");
      return;
    }

    const connectionId = crypto.randomUUID();
    logger.info(
      {
        event: "yjs_client_connected",
        connection_id: connectionId,
        ...roomCodeLogFields(roomName),
      },
      "Yjs client connected",
    );
    const accessInterval =
      options.accessService &&
      setInterval(() => {
        void validateAccess().then((validation) => {
          if (!validation.allowed) {
            closeForAccess(validation.reason);
          }
        });
      }, accessRevalidationIntervalMs);
    accessInterval?.unref();
    ws.on("close", () => {
      if (accessInterval) clearInterval(accessInterval);
    });

    setupWSConnection(
      ws,
      req,
      logger,
      {
        maxMessageBytes,
        maxDocBytes,
      },
      roomName,
      connectionId,
      {
        validateMessage: async () => {
          const validation = await validateAccess();
          if (validation.allowed) return true;
          closeForAccess(validation.reason);
          return false;
        },
      },
    );
  });

  return {
    wss,
    getDoc: (roomCode: string) => findSharedDoc(normalizeRoomCode(roomCode)),
  };
}

function registerRoomCleanupHook(): void {
  if (roomCleanupRegistered) {
    return;
  }

  roomManager.onDestroy((roomCode) => {
    destroySharedDoc(roomCode);
  });
  roomCleanupRegistered = true;
}

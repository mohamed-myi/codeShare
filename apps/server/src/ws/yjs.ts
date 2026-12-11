import crypto from "node:crypto";
import type { Logger } from "pino";
import { WebSocketServer } from "ws";
import type * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import { roomManager } from "../models/RoomManager.js";
import type { AccessService } from "../services/AccessService.js";
import { extractRoomName, setupWSConnection } from "./yjsConnection.js";
import { destroyAllSharedDocs, destroySharedDoc, findSharedDoc } from "./yjsDocRegistry.js";

let roomCleanupRegistered = false;

interface YjsServerResult {
  wss: WebSocketServer;
  getDoc: (roomCode: string) => Y.Doc | undefined;
}

// Origin and first access checks run before the upgrade, in upgrade.ts.
interface YjsServerOptions {
  maxMessageBytes?: number;
  maxDocBytes?: number;
  accessService?: AccessService;
  accessRevalidationIntervalMs?: number;
}

export function setupYjsServer(logger: Logger, options: YjsServerOptions = {}): YjsServerResult {
  registerRoomCleanupHook();
  const maxMessageBytes = options.maxMessageBytes ?? 32_768;
  const maxDocBytes = options.maxDocBytes ?? 65_536;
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
          origin: req.headers.origin,
          reason: "private_access_required",
          access_reason: reason,
        },
        "Yjs connection rejected: private access required",
      );
      ws.close(4401, "Access required");
    };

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

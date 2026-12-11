import crypto from "node:crypto";
import type { Logger } from "pino";
import { WebSocketServer } from "ws";
import type * as Y from "yjs";
import { roomCodeLogFields } from "../lib/logger.js";
import type { RedisClients } from "../lib/redis/clients.js";
import { normalizeRoomCode } from "../lib/roomCode.js";
import { MemoryRoomStore } from "../models/MemoryRoomStore.js";
import { roomManager } from "../models/RoomManager.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { AccessService } from "../services/AccessService.js";
import { DocUnavailableError, type RoomDocs } from "./roomDocs.js";
import { extractRoomName, setupWSConnection } from "./yjsConnection.js";
import { type RoomDestroySource, YjsDocRegistry } from "./yjsDocRegistry.js";
import { createRedisReplication } from "./yjsRedisReplication.js";
import { createMemoryReplication } from "./yjsReplication.js";
import type { RedisReplicationTuning, ReplicationTestHooks } from "./yjsReplicationTuning.js";

type RoomLookup = Pick<RoomStore, "get">;

interface YjsServerResult {
  wss: WebSocketServer;
  /** The doc loaded on this instance, if any. Server code reads through `docs`. */
  getDoc: (roomCode: string) => Y.Doc | undefined;
  docs: RoomDocs;
  registry: YjsDocRegistry;
}

/** Shares each room's document between instances through Redis. */
export interface YjsRedisOptions {
  clients: RedisClients;
  keyPrefix: string;
  snapshotTtlMs: number;
  idleUnloadMs?: number;
  tuning?: Partial<RedisReplicationTuning>;
  testHooks?: ReplicationTestHooks;
}

// Origin and first access checks run before the upgrade, in upgrade.ts.
interface YjsServerOptions {
  maxMessageBytes?: number;
  maxDocBytes?: number;
  accessService?: AccessService;
  accessRevalidationIntervalMs?: number;
  redis?: YjsRedisOptions;
  /** Room destroy events; defaults to the in-process RoomManager. */
  onRoomDestroy?: RoomDestroySource;
  /** Where server readers check that a room exists; defaults to the in-process rooms. */
  roomStore?: RoomLookup;
}

export function setupYjsServer(logger: Logger, options: YjsServerOptions = {}): YjsServerResult {
  const maxMessageBytes = options.maxMessageBytes ?? 32_768;
  const maxDocBytes = options.maxDocBytes ?? 65_536;
  const accessRevalidationIntervalMs = options.accessRevalidationIntervalMs ?? 15_000;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxMessageBytes,
  });
  const registry = createRegistry(logger, { ...options, maxMessageBytes, maxDocBytes });

  wss.on("close", () => {
    void registry.close();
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

    setupWSConnection({
      conn: ws,
      registry,
      logger,
      limits: { maxMessageBytes, maxDocBytes },
      docName: roomName,
      connectionId,
      guards: {
        validateMessage: async () => {
          const validation = await validateAccess();
          if (validation.allowed) return true;
          closeForAccess(validation.reason);
          return false;
        },
      },
    });
  });

  return {
    wss,
    getDoc: (roomCode: string) => registry.findDoc(normalizeRoomCode(roomCode)),
    docs: createRoomDocs(registry, options.roomStore ?? new MemoryRoomStore()),
    registry,
  };
}

function createRegistry(
  logger: Logger,
  options: YjsServerOptions & { maxMessageBytes: number; maxDocBytes: number },
): YjsDocRegistry {
  const redis = options.redis;
  return new YjsDocRegistry({
    logger,
    onRoomDestroy: options.onRoomDestroy ?? ((listener) => roomManager.onDestroy(listener)),
    idleUnloadMs: redis?.idleUnloadMs,
    createReplication: redis
      ? createRedisReplication({
          ...redis,
          logger,
          maxDocBytes: options.maxDocBytes,
          maxMessageBytes: options.maxMessageBytes,
        })
      : createMemoryReplication,
  });
}

/** Server readers and writers. A room that no longer exists never gets a doc. */
function createRoomDocs(registry: YjsDocRegistry, rooms: RoomLookup): RoomDocs {
  const roomCodeFor = async (roomCode: string) => {
    const code = normalizeRoomCode(roomCode);
    const room = await rooms.get(code).catch((cause: unknown) => {
      throw new DocUnavailableError("load_failed", { cause });
    });
    if (!room) throw new DocUnavailableError("room_not_found");
    return code;
  };
  return {
    loadDoc: async (roomCode) => registry.loadDoc(await roomCodeFor(roomCode)),
    retainDoc: async (roomCode) => registry.retainDoc(await roomCodeFor(roomCode)),
    replaceText: async (roomCode, text) =>
      registry.replaceText(await roomCodeFor(roomCode), text),
  };
}

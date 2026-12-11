import { randomUUID } from "node:crypto";
import http from "node:http";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import type { Config } from "../../config.js";
import { deadInstanceRepair } from "../../lib/deadInstanceRepair.js";
import { sweepIdleRooms } from "../../lib/idleRoomSweep.js";
import { LocalRooms } from "../../lib/localRooms.js";
import { createLogger } from "../../lib/logger.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import { attachRedisAdapter } from "../../lib/redis/socketIoAdapter.js";
import { announceReleasedUsers, type OnUsersReleased } from "../../lib/releasedUsers.js";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import { createRoomRuntime, type RoomRuntime } from "../../lib/roomRuntime.js";
import type { HeartbeatClient } from "../../models/redisRoomStore/instanceHeartbeat.js";
import type { InterviewerSupervisor } from "../../services/interviewer/InterviewerSupervisor.js";
import { reconnectLocalClients } from "../../ws/reconnectLocalClients.js";
import { closeRoomSockets } from "../../ws/roomClosedSockets.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { setupYjsServer } from "../../ws/yjs.js";
import { createTestConfig } from "./configHelper.js";
import { listenOnLocalhost, TEST_HOST } from "./networkTestHelper.js";
import { connectTestClients } from "./redisRoomStoreFixtures.js";
import { type JoinResult, nextJoinResult } from "./roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "./socketTestHelper.js";

const logger = createLogger("silent");

export interface InstanceOptions {
  url: string;
  keyPrefix: string;
  heartbeatTtlMs: number;
  commandTimeoutMs?: number;
  /** How long a crashed instance keeps a room's interviewer. */
  interviewerLeaseTtlMs?: number;
  config?: Partial<Config>;
  deps?: Omit<
    SocketIODeps,
    | "roomStore"
    | "roomTimers"
    | "instance"
    | "roomDocs"
    | "deadlines"
    | "onRoomDestroy"
    | "onRoomRemovedHere"
    | "onHeartbeatLapse"
    | "interviewerBackend"
  >;
}

/** One server process in a test: its own Redis clients, runtime, bus, Socket.io and Yjs servers. */
export interface TestInstance {
  runtime: RoomRuntime;
  /** Where Socket.io clients connect to this instance. */
  port: number;
  io: Server;
  redis: RedisClients;
  yjs: ReturnType<typeof setupYjsServer>;
  /** Where y-websocket clients connect to this instance. */
  yjsUrl: string;
  /** Rooms this instance holds sockets or editor connections for. */
  localRooms: LocalRooms;
  /** Undefined unless the deps turn the interviewer on. */
  interviewers: InterviewerSupervisor | undefined;
  /** What production runs after a release: USER_LEFT plus a grace deadline per user. */
  announce: OnUsersReleased;
  /** One idle sweep with dead-instance repair, as the upkeep timer runs it. */
  sweep(): Promise<number>;
  /** Connects a client to this instance and sends a join. */
  join(roomCode: string, displayName: string, reconnectToken?: string): Promise<JoinedClient>;
  /** Connects a client that reconnects on its own, like the app's. Sends nothing. */
  connect(roomCode: string): ClientSocket;
  /** Fails every room store, heartbeat and deadline command, like a lost Redis link. */
  setRedisReachable(isReachable: boolean): void;
  /** Stops without any clean step, like a killed process: no writes, no heartbeat delete. */
  crash(): Promise<void>;
  close(): Promise<void>;
}

export interface JoinedClient {
  client: ClientSocket;
  result: JoinResult;
}

interface InstanceParts {
  runtime: RoomRuntime;
  redis: RedisClients;
  bus: RoomBus;
  clients: ClientSocket[];
  server: Awaited<ReturnType<typeof createTestServer>>;
  yjs: ReturnType<typeof setupYjsServer>;
  yjsHttp: http.Server;
  interviewers: InterviewerSupervisor | undefined;
}

export async function startInstance(options: InstanceOptions): Promise<TestInstance> {
  const redis = await connectTestClients(options.url, {
    commandTimeoutMs: options.commandTimeoutMs ?? 200,
  });
  const config = createTestConfig({
    STATE_STORE: "redis",
    REDIS_KEY_PREFIX: options.keyPrefix,
    ...options.config,
  });
  const bus = createRoomBus({
    kind: "redis",
    clients: redis,
    keyPrefix: options.keyPrefix,
    logger,
  });
  const link = switchableLink(redis);
  const runtime = createRoomRuntime({
    config,
    logger,
    bus,
    instanceId: randomUUID(),
    redis: link.redis,
    heartbeatTtlMs: options.heartbeatTtlMs,
    // Leaves a 400ms binding window (TTL - 2 deadlines - budget), over the 300ms beat interval.
    updateBudgetMs: 100,
    interviewerLeaseTtlMs: options.interviewerLeaseTtlMs,
  });
  await runtime.closures.listen();
  await runtime.heartbeat?.start();
  const server = await createTestServer({ pingInterval: 60_000, pingTimeout: 60_000 });
  await attachRedisAdapter(server.io, { clients: redis, keyPrefix: options.keyPrefix, logger });
  runtime.closures.onRoomDestroy((roomCode) => closeRoomSockets(server.io, roomCode));
  const yjs = setupYjsServer(logger, {
    redis: { clients: redis, keyPrefix: options.keyPrefix, snapshotTtlMs: 60_000 },
    onRoomDestroy: runtime.closures.onRoomDestroy,
    roomStore: runtime.store,
  });
  const { yjsHttp, yjsUrl } = await listenForEditors(yjs);
  runtime.heartbeat?.onLapse((gapMs) =>
    reconnectLocalClients({ io: server.io, wss: yjs.wss, logger }, gapMs),
  );
  const { interviewers } = setupSocketIO(server.io, logger, {
    ...options.deps,
    roomStore: runtime.store,
    roomTimers: runtime.timers,
    deadlines: runtime.deadlines,
    onRoomDestroy: runtime.closures.onRoomDestroy,
    onRoomRemovedHere: runtime.closures.onRoomRemovedHere,
    onHeartbeatLapse: runtime.heartbeat?.onLapse.bind(runtime.heartbeat),
    instance: runtime.instance,
    roomDocs: yjs.docs,
    interviewerBackend: runtime.interviewerBackend,
  });
  const localRooms = new LocalRooms({
    socketRooms: () => server.io.of("/").adapter.rooms,
    editorRooms: () => yjs.registry.roomsWithConnections(),
  });
  const parts: InstanceParts = {
    runtime,
    redis,
    bus,
    clients: [],
    server,
    yjs,
    yjsHttp,
    interviewers,
  };
  const announce = announceReleasedUsers({
    getIo: () => server.io,
    deadlines: runtime.deadlines,
    logger,
  });
  return {
    runtime,
    port: server.port,
    io: server.io,
    redis,
    yjs,
    yjsUrl,
    localRooms,
    interviewers,
    announce,
    sweep: () => sweepOnce(runtime, announce),
    join: (roomCode, displayName, token) => joinOn(parts, { roomCode, displayName, token }),
    connect: (roomCode) => connectOn(parts, roomCode),
    setRedisReachable: link.setReachable,
    crash: () => crash(parts),
    close: () => close(parts),
  };
}

function sweepOnce(runtime: RoomRuntime, onUsersReleased: OnUsersReleased): Promise<number> {
  return sweepIdleRooms({
    store: runtime.store,
    idleRoomTtlMs: 60_000,
    logger,
    startRepair: deadInstanceRepair({
      store: runtime.store,
      instance: runtime.instance,
      logger,
      onUsersReleased,
    }),
  });
}

async function listenForEditors(yjs: ReturnType<typeof setupYjsServer>) {
  const yjsHttp = http.createServer();
  yjsHttp.on("upgrade", (req, socket, head) => {
    yjs.wss.handleUpgrade(req, socket, head, (ws) => yjs.wss.emit("connection", ws, req));
  });
  const port = await listenOnLocalhost(yjsHttp);
  return { yjsHttp, yjsUrl: `ws://${TEST_HOST}:${port}` };
}

function switchableLink(redis: RedisClients) {
  let isReachable = true;
  const command: HeartbeatClient = {
    sendCommand: (args) =>
      isReachable
        ? redis.command.sendCommand(args)
        : Promise.reject(new Error("Redis unreachable")),
    on: (event, listener) => redis.command.on(event, listener),
    off: (event, listener) => redis.command.off(event, listener),
  };
  return {
    redis: { command, commandTimeoutMs: redis.commandTimeoutMs },
    setReachable: (next: boolean) => {
      isReachable = next;
    },
  };
}

function connectOn(parts: InstanceParts, roomCode: string): ClientSocket {
  const client = createTestClient(parts.server.port, roomCode, {
    reconnectionDelay: 50,
    reconnectionDelayMax: 100,
  });
  parts.clients.push(client);
  return client;
}

async function joinOn(
  parts: InstanceParts,
  request: { roomCode: string; displayName: string; token?: string },
): Promise<JoinedClient> {
  const client = createTestClient(parts.server.port, request.roomCode, { reconnection: false });
  parts.clients.push(client);
  await waitForEvent(client, "connect");
  const result = nextJoinResult(client);
  client.emit(SocketEvents.USER_JOIN, {
    displayName: request.displayName,
    reconnectToken: request.token,
  });
  return { client, result: await result };
}

async function crash(parts: InstanceParts): Promise<void> {
  parts.runtime.timers.clearAll();
  // Gone before anything else runs, so no write or heartbeat delete lands.
  parts.redis.command.destroy();
  parts.redis.subscriber.destroy();
  // Its Redis is gone, so this only stops its timers: no save or release lands.
  await parts.interviewers?.close();
  await parts.runtime.heartbeat?.close();
  for (const client of parts.clients) client.disconnect();
  await closeEditors(parts);
  await parts.server.cleanup();
  parts.runtime.timers.clearAll();
  await parts.runtime.deadlines.stop();
}

async function close(parts: InstanceParts): Promise<void> {
  await parts.interviewers?.close();
  for (const client of parts.clients) client.disconnect();
  await closeEditors(parts);
  await parts.server.cleanup();
  parts.runtime.timers.clearAll();
  await parts.runtime.deadlines.stop();
  await parts.runtime.heartbeat?.close();
  await parts.runtime.closures.close();
  await parts.bus.close();
  await parts.redis.close();
}

async function closeEditors(parts: InstanceParts): Promise<void> {
  for (const client of parts.yjs.wss.clients) client.terminate();
  // A crashed instance's flush fails on its closed clients; that's expected.
  await parts.yjs.registry.close().catch(() => undefined);
  await new Promise<void>((resolve) => parts.yjs.wss.close(() => resolve()));
  await new Promise<void>((resolve) => parts.yjsHttp.close(() => resolve()));
}

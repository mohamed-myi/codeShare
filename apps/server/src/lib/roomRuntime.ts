import type { Logger } from "pino";
import {
  heldSeats,
  type InstanceIdentity,
  releaseInstanceUsers,
  soloInstance,
} from "../models/connectionOwner.js";
import {
  createInstanceHeartbeat,
  createRoomStore,
  type RoomStoreConfig,
  type RoomStoreRedis,
  roomKeyTtlMs,
} from "../models/createRoomStore.js";
import { observeRoomStore } from "../models/observedRoomStore.js";
import type { ManagedRoomStore } from "../models/RoomStore.js";
import type { InstanceHeartbeat } from "../models/redisRoomStore/instanceHeartbeat.js";
import {
  createInterviewerBackend,
  type InterviewerBackend,
} from "../services/interviewer/createInterviewers.js";
import { createDeadlineScheduler } from "./deadlines/createDeadlineScheduler.js";
import type { DeadlineScheduler } from "./deadlines/deadline.js";
import { roomCodeLogFields } from "./logger.js";
import { appMetrics } from "./metrics/appMetrics.js";
import type { OnUsersReleased } from "./releasedUsers.js";
import type { RoomBus } from "./roomBus.js";
import { RoomClosures } from "./roomClosures.js";
import { RoomTimers } from "./roomTimers.js";
import { committed } from "./stateVersion.js";

export interface RoomRuntimeOptions {
  config: RoomStoreConfig;
  logger: Logger;
  bus: RoomBus;
  instanceId: string;
  /** Required for STATE_STORE=redis. */
  redis?: RoomStoreRedis;
  /** How long peers see this instance alive without a beat. Default 15s. */
  heartbeatTtlMs?: number;
  /** Time one store write may take. Tests shorten it along with the heartbeat TTL. */
  updateBudgetMs?: number;
  /** How long a crashed instance keeps a room's interviewer. Default 15s. */
  interviewerLeaseTtlMs?: number;
}

/** This instance's view of rooms: the store plus the local state each room keeps here. */
export interface RoomRuntime {
  /** Reports every create and removal, so cleanup and metrics run on each destroy path. */
  store: ManagedRoomStore;
  closures: RoomClosures;
  timers: RoomTimers;
  /** In Redis exactly when the rooms are, so any instance that claims one can read its room. */
  deadlines: DeadlineScheduler;
  /** The interviewer's state, lease and events, in Redis exactly when the rooms are. */
  interviewerBackend: InterviewerBackend;
  instance: InstanceIdentity;
  /** Started before sockets are accepted. Undefined in memory mode, which has 1 instance. */
  heartbeat: InstanceHeartbeat | undefined;
  /**
   * Marks this instance's users disconnected in a shared store, before deadlines stop.
   * Returns how many. Memory mode releases none: its rooms end with the process.
   */
  releaseUsers(onUsersReleased: OnUsersReleased): Promise<number>;
  /** Memory mode destroys every room. A shared store keeps them and drops this heartbeat. */
  shutDown(): Promise<void>;
}

export function createRoomRuntime(options: RoomRuntimeOptions): RoomRuntime {
  const { logger, bus, instanceId } = options;
  const heartbeat = createInstanceHeartbeat(options.config, {
    logger,
    redis: options.redis,
    instanceId,
    heartbeatTtlMs: options.heartbeatTtlMs,
    updateBudgetMs: options.updateBudgetMs,
  });
  const closures = new RoomClosures({ bus, instanceId, logger });
  const timers = new RoomTimers();
  closures.onRoomDestroy((roomCode) => timers.clearRoom(roomCode));

  const store = observeRoomStore(
    createRoomStore(options.config, {
      logger,
      redis: options.redis,
      updateBudgetMs: options.updateBudgetMs,
    }),
    {
      onCreated: () => appMetrics.roomsCreated.inc(),
      // Counted only here, on the instance that removed the room.
      onDestroyed: (roomCode) => {
        appMetrics.roomsDestroyed.inc();
        void closures.announce(roomCode);
      },
    },
  );
  const deadlines = createDeadlineScheduler(
    {
      roomStoreKind: options.config.STATE_STORE,
      REDIS_KEY_PREFIX: options.config.REDIS_KEY_PREFIX,
    },
    { logger, redisClients: options.redis },
  );
  const instance = heartbeat ? heartbeatInstance(heartbeat) : soloInstance(instanceId);
  const releaseUsers = async (onUsersReleased: OnUsersReleased) =>
    heartbeat ? releaseInstanceRooms({ store, instanceId, logger, onUsersReleased }) : 0;
  // Peers release any user still bound here once the heartbeat key is gone.
  const shutDown = async () => (heartbeat ? heartbeat.close() : destroyAllRooms(store));
  return {
    store,
    closures,
    timers,
    deadlines,
    interviewerBackend: interviewerBackendFor(options),
    instance,
    heartbeat,
    releaseUsers,
    shutDown,
  };
}

function interviewerBackendFor(options: RoomRuntimeOptions): InterviewerBackend {
  const { config, redis } = options;
  return createInterviewerBackend(
    { roomStoreKind: config.STATE_STORE },
    {
      logger: options.logger,
      bus: options.bus,
      leaseTtlMs: options.interviewerLeaseTtlMs,
      redis: redis && {
        client: redis.command,
        commandTimeoutMs: redis.commandTimeoutMs,
        keyPrefix: config.REDIS_KEY_PREFIX,
        stateTtlMs: roomKeyTtlMs(config),
      },
    },
  );
}

function heartbeatInstance(heartbeat: InstanceHeartbeat): InstanceIdentity {
  return {
    id: heartbeat.instanceId,
    isBeating: () => heartbeat.isBeating(),
    canBindUsers: () => heartbeat.canBindUsers(),
    liveness: (instanceId) => heartbeat.isInstanceAlive(instanceId),
  };
}

/** Destroys every room in the store. For memory-mode shutdown and the test reset route. */
export async function destroyAllRooms(
  store: Pick<ManagedRoomStore, "listCodes" | "destroy">,
): Promise<void> {
  // Collect first so removals don't change the listing while it runs.
  const codes: string[] = [];
  for await (const code of store.listCodes()) codes.push(code);
  for (const code of codes) await store.destroy(code);
}

export interface ReleaseInstanceRoomsOptions {
  store: Pick<ManagedRoomStore, "listCodes" | "get" | "update">;
  instanceId: string;
  logger: Logger;
  onUsersReleased: OnUsersReleased;
}

/** Marks this instance's users disconnected in every room. Returns how many were released. */
export async function releaseInstanceRooms(options: ReleaseInstanceRoomsOptions): Promise<number> {
  const { store, instanceId, logger, onUsersReleased } = options;
  const nowMs = Date.now();
  let released = 0;
  for await (const roomCode of store.listCodes()) {
    try {
      const snapshot = await store.get(roomCode);
      const seats = snapshot ? heldSeats(snapshot, [instanceId]) : [];
      if (seats.length === 0) continue;
      const release = await store.update(
        roomCode,
        committed((room) => releaseInstanceUsers(room, { seats, nowMs })),
      );
      const users = release?.value;
      if (!release || !users || users.length === 0) continue;
      released += users.length;
      await onUsersReleased(roomCode, users, release.stateVersion);
    } catch (err) {
      logger.error(
        { event: "instance_room_release_failed", err, ...roomCodeLogFields(roomCode) },
        "Could not release this instance's users; peers release them once its heartbeat is gone",
      );
    }
  }
  logger.info({ event: "instance_rooms_released", released_users: released });
  return released;
}

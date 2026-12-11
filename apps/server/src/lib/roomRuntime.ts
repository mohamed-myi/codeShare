import type { Logger } from "pino";
import { type InstanceIdentity, soloInstance } from "../models/connectionOwner.js";
import {
  createInstanceHeartbeat,
  createRoomStore,
  type RoomStoreConfig,
  type RoomStoreRedis,
} from "../models/createRoomStore.js";
import { observeRoomStore } from "../models/observedRoomStore.js";
import type { ManagedRoomStore } from "../models/RoomStore.js";
import type { InstanceHeartbeat } from "../models/redisRoomStore/instanceHeartbeat.js";
import { destroyAgent } from "../services/interviewer/agentRegistry.js";
import { appMetrics } from "./metrics/appMetrics.js";
import type { RoomBus } from "./roomBus.js";
import { RoomClosures } from "./roomClosures.js";
import { RoomTimers } from "./roomTimers.js";

export interface RoomRuntimeOptions {
  config: RoomStoreConfig;
  logger: Logger;
  bus: RoomBus;
  instanceId: string;
  /** Required for STATE_STORE=redis. */
  redis?: RoomStoreRedis;
}

/** This instance's view of rooms: the store plus the local state each room keeps here. */
export interface RoomRuntime {
  /** Reports every create and removal, so cleanup and metrics run on each destroy path. */
  store: ManagedRoomStore;
  closures: RoomClosures;
  timers: RoomTimers;
  instance: InstanceIdentity;
  /** Started before sockets are accepted. Undefined in memory mode, which has 1 instance. */
  heartbeat: InstanceHeartbeat | undefined;
}

export function createRoomRuntime(options: RoomRuntimeOptions): RoomRuntime {
  const { logger, bus, instanceId } = options;
  const heartbeat = createInstanceHeartbeat(options.config, {
    logger,
    redis: options.redis,
    instanceId,
  });
  const closures = new RoomClosures({ bus, instanceId, logger });
  const timers = new RoomTimers();
  closures.onRoomDestroy((roomCode) => timers.clearRoom(roomCode));
  closures.onRoomDestroy(destroyAgent);

  const store = observeRoomStore(
    createRoomStore(options.config, { logger, redis: options.redis }),
    {
      onCreated: () => appMetrics.roomsCreated.inc(),
      // Counted only here, on the instance that removed the room.
      onDestroyed: (roomCode) => {
        appMetrics.roomsDestroyed.inc();
        void closures.announce(roomCode);
      },
    },
  );
  const instance = heartbeat ? heartbeatInstance(heartbeat) : soloInstance(instanceId);
  return { store, closures, timers, instance, heartbeat };
}

function heartbeatInstance(heartbeat: InstanceHeartbeat): InstanceIdentity {
  return {
    id: heartbeat.instanceId,
    isBeating: () => heartbeat.isBeating(),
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

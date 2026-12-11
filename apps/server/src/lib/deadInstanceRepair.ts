import type { Logger } from "pino";
import {
  type InstanceIdentity,
  type InstanceLiveness,
  isConnectedFlagStale,
  releaseInstanceUsers,
} from "../models/connectionOwner.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import { roomCodeLogFields } from "./logger.js";
import type { OnUsersReleased } from "./releasedUsers.js";

export interface DeadInstanceRepairOptions {
  store: Pick<RoomStore, "get" | "update">;
  instance: InstanceIdentity;
  logger: Logger;
  /** Tells the room who left and starts their grace periods. Runs only after the write commits. */
  onUsersReleased: OnUsersReleased;
}

/** Repairs one room. Never rejects: a failure is logged and the next sweep tries again. */
export type RoomRepair = (roomCode: string) => Promise<void>;

/**
 * Returns a factory for one sweep's repair. Each sweep reads an instance's heartbeat
 * at most once, and releases users only on "dead", so "unknown" waits for a later sweep.
 */
export function deadInstanceRepair(options: DeadInstanceRepairOptions): () => RoomRepair {
  return () => {
    const liveness = new Map<string, Promise<InstanceLiveness>>();
    const readLiveness = (id: string) => {
      let read = liveness.get(id);
      if (!read) {
        read = options.instance.liveness(id);
        liveness.set(id, read);
      }
      return read;
    };
    const nowMs = Date.now();
    return async (roomCode) => {
      try {
        await repairRoom(options, { roomCode, nowMs, readLiveness });
      } catch (err) {
        options.logger.error(
          { event: "dead_instance_repair_failed", err, ...roomCodeLogFields(roomCode) },
          "Could not release users of a dead instance; the next sweep tries again",
        );
      }
    };
  };
}

interface RepairRun {
  roomCode: string;
  nowMs: number;
  readLiveness: (id: string) => Promise<InstanceLiveness>;
}

async function repairRoom(options: DeadInstanceRepairOptions, run: RepairRun): Promise<void> {
  const snapshot = await options.store.get(run.roomCode);
  if (!snapshot) return;
  const dead = await findDeadOwners(snapshot, options.instance.id, run.readLiveness);
  if (dead.length === 0) return;
  const released = await options.store.update(run.roomCode, (room) =>
    releaseInstanceUsers(room, { instanceIds: dead, nowMs: run.nowMs }),
  );
  // Another sweeper may have released them first; its write found them, so it tells the room.
  if (!released || released.length === 0) return;
  options.logger.info(
    {
      event: "dead_instance_users_released",
      ...roomCodeLogFields(run.roomCode),
      dead_instance_ids: dead,
      released_users: released.length,
    },
    "Released users of a dead instance",
  );
  await options.onUsersReleased(run.roomCode, released);
}

async function findDeadOwners(
  room: Room,
  selfInstanceId: string,
  readLiveness: (id: string) => Promise<InstanceLiveness>,
): Promise<string[]> {
  const dead = new Set<string>();
  for (const user of room.users) {
    const owner = user.connectedInstanceId;
    if (!user.connected || owner === null || owner === selfInstanceId || dead.has(owner)) continue;
    const ownerLiveness = await readLiveness(owner);
    if (isConnectedFlagStale(user, { selfInstanceId, ownerLiveness })) dead.add(owner);
  }
  return [...dead];
}

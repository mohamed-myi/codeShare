import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapStoreForPurity } from "../../__tests__/helpers/frozenStoreHelper.js";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import type { InstanceIdentity, InstanceLiveness } from "../../models/connectionOwner.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";
import type { ReleasedUser } from "../../models/roomLifecycle.js";
import { deadInstanceRepair } from "../deadInstanceRepair.js";
import { sweepIdleRooms } from "../idleRoomSweep.js";

const SELF = "instance-self";
const DEAD = "instance-dead";
const ALIVE = "instance-alive";
const NOW = new Date("2099-01-01T00:00:00Z");
const IDLE_TTL_MS = 5 * 60 * 1000;
// The default grace period of a new room.
const GRACE_MS = 5 * 60 * 1000;

function identity(liveness: Record<string, InstanceLiveness>) {
  return {
    id: SELF,
    isBeating: () => true,
    canBindUsers: () => true,
    liveness: vi.fn(async (id: string) => liveness[id] ?? "unknown"),
  } satisfies InstanceIdentity;
}

describe("dead instance repair in the sweep", () => {
  let store: ManagedRoomStore;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    store = wrapStoreForPurity(new MemoryRoomStore());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A room whose users are connected on the given instances, last active long ago. */
  async function roomOn(...owners: string[]): Promise<string> {
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      owners.forEach((owner, index) => {
        const user = room.addUser(`User ${index}`, "peer", `socket-${index}`);
        room.bindUserInstance(user.id, owner);
      });
      room.lastActivityAt = new Date("2098-12-31T00:00:00Z");
    });
    return roomCode;
  }

  function sweeper(instance: InstanceIdentity) {
    const released: Array<{ roomCode: string; users: readonly ReleasedUser[] }> = [];
    const logs = captureLogs();
    const sweep = () =>
      sweepIdleRooms({
        store,
        idleRoomTtlMs: IDLE_TTL_MS,
        logger: logs.logger,
        startRepair: deadInstanceRepair({
          store,
          instance,
          logger: logs.logger,
          onUsersReleased: async (roomCode, users) => {
            released.push({ roomCode, users });
          },
        }),
      });
    return { sweep, released, logs };
  }

  it("marks a dead instance's users disconnected once and tells the room", async () => {
    const roomCode = await roomOn(DEAD, ALIVE);
    const { sweep, released } = sweeper(identity({ [DEAD]: "dead", [ALIVE]: "alive" }));

    await sweep();
    await sweep();

    const room = await store.get(roomCode);
    expect(released).toEqual([
      {
        roomCode,
        users: [{ userId: room?.users[0]?.id, graceEndsAtMs: NOW.getTime() + GRACE_MS }],
      },
    ]);
    expect(room?.users[0]).toMatchObject({
      connected: false,
      socketId: null,
      disconnectedAt: NOW.getTime(),
    });
    expect(room?.users[1]).toMatchObject({ connected: true, connectedInstanceId: ALIVE });
  });

  it.each<InstanceLiveness>([
    "unknown",
    "alive",
  ])("leaves users alone while their instance is %s", async (liveness) => {
    const roomCode = await roomOn(DEAD);
    const { sweep, released } = sweeper(identity({ [DEAD]: liveness }));

    await sweep();

    expect(released).toEqual([]);
    expect((await store.get(roomCode))?.users[0]?.connected).toBe(true);
  });

  it("never judges its own users and reads each instance once per sweep", async () => {
    await roomOn(SELF, DEAD);
    await roomOn(DEAD);
    const instance = identity({ [DEAD]: "dead" });

    await sweeper(instance).sweep();

    expect(instance.liveness.mock.calls).toEqual([[DEAD]]);
  });

  it("keeps a released room for the idle time, then the normal idle rule removes it", async () => {
    const roomCode = await roomOn(DEAD);
    const { sweep } = sweeper(identity({ [DEAD]: "dead" }));

    await sweep();
    expect(await store.get(roomCode)).toBeDefined();

    vi.setSystemTime(NOW.getTime() + IDLE_TTL_MS + 1);
    await sweep();
    expect(await store.get(roomCode)).toBeUndefined();
  });

  it("tells the room once when 2 instances sweep at the same time", async () => {
    const roomCode = await roomOn(DEAD, ALIVE);
    const first = sweeper(identity({ [DEAD]: "dead", [ALIVE]: "alive" }));
    const second = sweeper(identity({ [DEAD]: "dead", [ALIVE]: "alive" }));

    await Promise.all([first.sweep(), second.sweep()]);

    expect([...first.released, ...second.released]).toHaveLength(1);
    expect((await store.get(roomCode))?.users[1]?.connected).toBe(true);
  });

  it("logs a failed repair and still runs the idle check", async () => {
    const roomCode = await roomOn();
    const failing = identity({});
    const broken: Pick<ManagedRoomStore, "get" | "update"> = {
      get: () => Promise.reject(new Error("down")),
      update: (code, mutate) => store.update(code, mutate),
    };
    const logs = captureLogs();

    const destroyed = await sweepIdleRooms({
      store,
      idleRoomTtlMs: IDLE_TTL_MS,
      logger: logs.logger,
      startRepair: deadInstanceRepair({
        store: broken,
        instance: failing,
        logger: logs.logger,
        onUsersReleased: async () => {},
      }),
    });

    expect(destroyed).toBe(1);
    expect(await store.get(roomCode)).toBeUndefined();
    expect(logs.entries().map((entry) => entry.event)).toContain("dead_instance_repair_failed");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapStoreForPurity } from "../../__tests__/helpers/frozenStoreHelper.js";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import type {
  InstanceIdentity,
  InstanceLiveness,
  ReleasedSeat,
} from "../../models/connectionOwner.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";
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
    const released: Array<{ roomCode: string; users: readonly ReleasedSeat[] }> = [];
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
        users: [
          {
            userId: room?.users[0]?.id,
            graceEndsAtMs: NOW.getTime() + GRACE_MS,
            socketId: "socket-0",
          },
        ],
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

  it("never judges its own users, reads dead per room and alive once per sweep", async () => {
    await roomOn(SELF, DEAD);
    await roomOn(DEAD);
    await roomOn(ALIVE);
    await roomOn(ALIVE);
    const instance = identity({ [DEAD]: "dead", [ALIVE]: "alive" });

    await sweeper(instance).sweep();

    expect(instance.liveness.mock.calls).toEqual([[DEAD], [DEAD], [ALIVE]]);
  });

  /** Codes in the order the sweep visits them. */
  async function listed(): Promise<string[]> {
    const codes: string[] = [];
    for await (const code of store.listCodes()) codes.push(code);
    return codes;
  }

  /** What a user's reconnect to the lapsed instance does: a new socket, bound to it again. */
  async function retakeSeat(roomCode: string): Promise<void> {
    await store.update(roomCode, (room) => {
      const user = room.users[0];
      if (!user) throw new Error("no user");
      user.socketId = "socket-after-lapse";
      room.bindUserInstance(user.id, DEAD);
    });
  }

  it("keeps a seat taken back after a lapse when a later room reads the instance alive", async () => {
    await roomOn(DEAD);
    await roomOn(DEAD);
    const [first, second] = await listed();
    const instance = identity({});
    instance.liveness
      .mockImplementationOnce(async () => "dead")
      .mockImplementationOnce(async () => {
        // The instance's beat lands and its user reconnects while the sweep runs.
        await retakeSeat(second ?? "");
        return "alive";
      });
    const { sweep, released } = sweeper(instance);

    await sweep();

    expect(released.map((entry) => entry.roomCode)).toEqual([first]);
    expect((await store.get(second ?? ""))?.users[0]).toMatchObject({
      connected: true,
      socketId: "socket-after-lapse",
    });
  });

  it("releases only the seats its snapshot saw", async () => {
    const roomCode = await roomOn(DEAD);
    const instance = identity({});
    instance.liveness.mockImplementationOnce(async () => {
      // The seat is taken back between the snapshot and the write; the verdict is stale.
      await retakeSeat(roomCode);
      return "dead";
    });
    const { sweep, released } = sweeper(instance);

    await sweep();

    expect(released).toEqual([]);
    expect((await store.get(roomCode))?.users[0]?.connected).toBe(true);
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

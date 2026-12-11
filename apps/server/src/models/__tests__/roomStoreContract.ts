import type { RoomMode } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Room } from "../Room.js";
import type { RoomStore } from "../RoomStore.js";
import { RoomStateInvalidError } from "../roomStoreErrors.js";

export interface RoomStoreContractOptions {
  makeStore: () => RoomStore;
  // False only for stores that hand out live objects.
  isolatesSnapshots: boolean;
  // Called from a mutator: writes the next version from outside the store. Shared stores only.
  writeRival?: (room: Room, change: (rival: Room) => void) => void;
}

const MISSING_CODE = "zzz-zzz";

/** Registers the RoomStore contract tests for one store setup. */
export function registerRoomStoreContract(name: string, options: RoomStoreContractOptions): void {
  describe(`RoomStore contract: ${name}`, () => {
    let store: RoomStore;
    const createdCodes: string[] = [];

    beforeEach(() => {
      store = options.makeStore();
    });

    afterEach(async () => {
      for (const code of createdCodes) {
        await store.destroy(code);
      }
      createdCodes.length = 0;
    });

    async function createRoom(mode: RoomMode = "collaboration"): Promise<string> {
      const room = await store.create(mode);
      createdCodes.push(room.roomCode);
      return room.roomCode;
    }

    registerBasicTests(() => store, createRoom);
    registerUpdateTests(() => store, createRoom);
    registerDestroyIfTests(() => store, createRoom);
    registerVersionTests(() => store, createRoom);
    if (options.writeRival) registerConflictTests(() => store, createRoom, options.writeRival);
    if (options.isolatesSnapshots) {
      registerIsolationTests(() => store, createRoom);
    }
  });
}

type CreateRoom = (mode?: RoomMode) => Promise<string>;

function registerBasicTests(getStore: () => RoomStore, createRoom: CreateRoom): void {
  it("create returns a room with the given mode that get can find", async () => {
    const code = await createRoom("interview");

    const found = await getStore().get(code);
    expect(found?.roomCode).toBe(code);
    expect(found?.mode).toBe("interview");
  });

  it("get returns undefined for an unknown code", async () => {
    expect(await getStore().get(MISSING_CODE)).toBeUndefined();
  });

  it("destroy removes the room and reports it", async () => {
    const code = await createRoom();
    await expect(getStore().destroy(code)).resolves.toBe(true);
    expect(await getStore().get(code)).toBeUndefined();
  });

  it("destroy on an unknown code resolves false", async () => {
    await expect(getStore().destroy(MISSING_CODE)).resolves.toBe(false);
  });

  it("count follows create and destroy", async () => {
    const before = await getStore().count();
    const code = await createRoom();
    expect(await getStore().count()).toBe(before + 1);
    await getStore().destroy(code);
    expect(await getStore().count()).toBe(before);
  });
}

function registerUpdateTests(getStore: () => RoomStore, createRoom: CreateRoom): void {
  it("update applies the change so get sees it", async () => {
    const code = await createRoom();
    await getStore().update(code, (room) => {
      room.problemId = "problem-1";
      room.addUser("Alice", "peer", "socket-1");
    });

    const found = await getStore().get(code);
    expect(found?.problemId).toBe("problem-1");
    expect(found?.users.map((user) => user.displayName)).toEqual(["Alice"]);
  });

  it("update returns the value the mutator returns", async () => {
    const code = await createRoom();
    const userId = await getStore().update(
      code,
      (room) => room.addUser("Alice", "peer", "socket-1").id,
    );
    const found = await getStore().get(code);
    expect(userId).toBe(found?.users[0]?.id);
  });

  it("update on an unknown code returns undefined without calling the mutator", async () => {
    let calls = 0;
    const result = await getStore().update(MISSING_CODE, () => {
      calls += 1;
      return "changed";
    });
    expect(result).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("update increases the version by 1", async () => {
    const code = await createRoom();
    const before = (await getStore().get(code))?.version ?? -1;
    await getStore().update(code, (room) => {
      room.hintsUsed += 1;
    });
    expect((await getStore().get(code))?.version).toBe(before + 1);
  });

  it("the mutator's sync carries the version it commits, rising on every update even with no change", async () => {
    const code = await createRoom();
    let previous = (await getStore().get(code))?.version ?? -1;

    for (let step = 0; step < 3; step++) {
      const sent = await getStore().update(code, (room) => room.toSyncPayload().stateVersion);
      const stored = (await getStore().get(code))?.version;
      expect(sent).toBe(stored);
      expect(stored).toBe(previous + 1);
      previous = stored ?? -1;
    }
  });
}

function registerVersionTests(getStore: () => RoomStore, createRoom: CreateRoom): void {
  it("a throwing mutator leaves the version, and the next update commits 1 more", async () => {
    const code = await createRoom();
    await getStore().update(code, () => undefined);

    const failed = getStore().update(code, () => {
      throw new Error("mutator failed");
    });

    await expect(failed).rejects.toThrow("mutator failed");
    expect((await getStore().get(code))?.version).toBe(1);
    const sent = await getStore().update(code, (room) => room.toSyncPayload().stateVersion);
    expect(sent).toBe(2);
    expect((await getStore().get(code))?.version).toBe(2);
  });
}

function registerConflictTests(
  getStore: () => RoomStore,
  createRoom: CreateRoom,
  writeRival: NonNullable<RoomStoreContractOptions["writeRival"]>,
): void {
  it("re-runs a mutator after a conflict on the new read version + 1", async () => {
    const code = await createRoom();
    const seen: number[] = [];

    const sent = await getStore().update(code, (room) => {
      seen.push(room.version);
      if (seen.length === 1) writeRival(room, (rival) => (rival.problemId = "rival-change"));
      room.hintsUsed += 1;
      return room.toSyncPayload().stateVersion;
    });

    expect(seen).toEqual([1, 2]);
    expect(sent).toBe(2);
    const stored = await getStore().get(code);
    expect(stored).toMatchObject({ version: 2, problemId: "rival-change", hintsUsed: 1 });
  });
}

function registerDestroyIfTests(getStore: () => RoomStore, createRoom: CreateRoom): void {
  it("destroyIf removes the room when the check passes on its current state", async () => {
    const code = await createRoom();
    await getStore().update(code, (room) => {
      room.problemId = "problem-1";
    });

    const destroyed = await getStore().destroyIf(code, (room) => room.problemId === "problem-1");

    expect(destroyed).toBe(true);
    expect(await getStore().get(code)).toBeUndefined();
  });

  it("destroyIf keeps the room when the check fails", async () => {
    const code = await createRoom();
    await getStore().update(code, (room) => {
      room.addUser("Alice", "peer", "socket-1");
    });

    const destroyed = await getStore().destroyIf(code, (room) => room.users.length === 0);

    expect(destroyed).toBe(false);
    expect((await getStore().get(code))?.users).toHaveLength(1);
  });

  it("destroyIf on an unknown code returns false without calling the check", async () => {
    let calls = 0;
    const destroyed = await getStore().destroyIf(MISSING_CODE, () => {
      calls += 1;
      return true;
    });
    expect(destroyed).toBe(false);
    expect(calls).toBe(0);
  });
}

function registerIsolationTests(getStore: () => RoomStore, createRoom: CreateRoom): void {
  it("an update that leaves the room invalid rejects and writes nothing", async () => {
    const code = await createRoom();

    const update = getStore().update(code, (room) => {
      for (const name of ["A", "B", "C"]) room.addUser(name, "peer", `socket-${name}`);
    });

    await expect(update).rejects.toBeInstanceOf(RoomStateInvalidError);
    expect((await getStore().get(code))?.users).toEqual([]);
  });

  it("a throwing mutator rejects and leaves the room unchanged", async () => {
    const code = await createRoom();
    const before = (await getStore().get(code))?.toJSON();

    const update = getStore().update(code, (room) => {
      room.hintsUsed = 5;
      room.addUser("Alice", "peer", "socket-1");
      throw new Error("mutator failed");
    });

    await expect(update).rejects.toThrow("mutator failed");
    expect((await getStore().get(code))?.toJSON()).toEqual(before);
  });

  it("changing a snapshot from get does not change the stored room", async () => {
    const code = await createRoom();
    await getStore().update(code, (room) => {
      room.addUser("Alice", "peer", "socket-1");
      room.customTestCases.push({ input: { nums: [1, 2] }, expectedOutput: 3 });
    });

    const snapshot = await getStore().get(code);
    if (!snapshot) throw new Error("room missing");
    snapshot.hintsUsed = 9;
    snapshot.users[0].displayName = "Mallory";
    (snapshot.customTestCases[0].input.nums as number[]).push(99);

    const stored = await getStore().get(code);
    expect(stored?.hintsUsed).toBe(0);
    expect(stored?.users[0].displayName).toBe("Alice");
    expect(stored?.customTestCases[0].input).toEqual({ nums: [1, 2] });
  });

  it("changing the room after update resolves does not change the stored room", async () => {
    const code = await createRoom();
    const captured = await getStore().update(code, (room) => room);
    if (!captured) throw new Error("room missing");
    captured.problemId = "late-change";

    expect((await getStore().get(code))?.problemId).toBeNull();
  });

  it("changing the room from create does not change the stored room", async () => {
    const room = await getStore().create("collaboration");
    const code = room.roomCode;
    try {
      room.problemId = "late-change";
      expect((await getStore().get(code))?.problemId).toBeNull();
    } finally {
      await getStore().destroy(code);
    }
  });
}

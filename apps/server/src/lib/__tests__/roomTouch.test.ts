import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogs } from "../../__tests__/helpers/roomLifecycleTestHelper.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { LocalRooms } from "../localRooms.js";
import { startRoomTouch, touchHeldRooms } from "../roomTouch.js";

const INTERVAL_MS = 60_000;

describe("room touch", () => {
  let store: MemoryRoomStore;
  let socketRooms: Map<string, Set<string>>;
  let editorRooms: Set<string>;
  let local: LocalRooms;
  let gone: string[];
  let logs: ReturnType<typeof captureLogs>;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new MemoryRoomStore();
    socketRooms = new Map();
    editorRooms = new Set();
    local = new LocalRooms({ socketRooms: () => socketRooms, editorRooms: () => editorRooms });
    gone = [];
    logs = captureLogs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function options() {
    return {
      store,
      heldRooms: () => local.held(),
      onRoomGone: (roomCode: string) => gone.push(roomCode),
      logger: logs.logger,
      intervalMs: INTERVAL_MS,
    };
  }

  it("touches a room held only by an editor connection", async () => {
    const { roomCode } = await store.create("collaboration");
    editorRooms.add(roomCode);
    const touch = vi.spyOn(store, "touchMany");

    const stop = startRoomTouch(options());
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    stop();

    expect(touch).toHaveBeenCalledWith([roomCode]);
    expect(gone).toEqual([]);
  });

  it("touches every room this instance holds sockets for, once per interval", async () => {
    const first = await store.create("collaboration");
    const second = await store.create("interview");
    socketRooms.set(first.roomCode, new Set(["socket-1"]));
    socketRooms.set(second.roomCode, new Set(["socket-2"]));
    const touch = vi.spyOn(store, "touchMany");

    const stop = startRoomTouch(options());
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    stop();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(touch).toHaveBeenCalledTimes(2);
    expect(touch.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([first.roomCode, second.roomCode]),
    );
  });

  it("cleans up locally for a held room that is gone from the store", async () => {
    const kept = await store.create("collaboration");
    const removed = await store.create("collaboration");
    editorRooms.add(kept.roomCode);
    editorRooms.add(removed.roomCode);
    await store.destroy(removed.roomCode);

    await touchHeldRooms(options());

    expect(gone).toEqual([removed.roomCode]);
  });

  it("refreshes interviewer history only for surviving rooms and retries failure independently", async () => {
    const kept = await store.create("interview");
    const goneRoom = await store.create("interview");
    editorRooms.add(kept.roomCode);
    socketRooms.set(goneRoom.roomCode, new Set(["socket"]));
    await store.destroy(goneRoom.roomCode);
    const touch = vi.spyOn(store, "touchMany");
    const touchMany = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    const stop = startRoomTouch({ ...options(), interviewerStore: { touchMany } });
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    stop();
    expect(touch).toHaveBeenCalledTimes(2);
    expect(touchMany.mock.calls).toEqual([[[kept.roomCode]], [[kept.roomCode]]]);
    expect(logs.entries().map((entry) => entry.event)).toContain("interviewer_touch_failed");
  });

  it("skips the store when no room is held", async () => {
    const touch = vi.spyOn(store, "touchMany");

    await touchHeldRooms(options());

    expect(touch).not.toHaveBeenCalled();
  });

  it("logs a failed touch and tries again on the next interval", async () => {
    const { roomCode } = await store.create("collaboration");
    editorRooms.add(roomCode);
    const touch = vi.spyOn(store, "touchMany").mockRejectedValueOnce(new Error("down"));

    const stop = startRoomTouch(options());
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    stop();

    expect(touch).toHaveBeenCalledTimes(2);
    expect(gone).toEqual([]);
    expect(logs.entries().map((entry) => entry.event)).toContain("room_touch_failed");
  });
});

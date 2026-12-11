import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../__tests__/helpers/logCaptureHelper.js";
import { createRoomBus, type RoomBus } from "../roomBus.js";
import { RoomClosures } from "../roomClosures.js";

const ROOM = "abc-def";
const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";

describe("RoomClosures", () => {
  const hub = new EventEmitter();
  const logs = createCapturingLogger();
  const opened: Array<{ bus: RoomBus; closures: RoomClosures }> = [];

  async function instance(instanceId: string) {
    const bus = createRoomBus({ kind: "memory", hub, keyPrefix: "test:", logger: logs.logger });
    const closures = new RoomClosures({ bus, instanceId, logger: logs.logger });
    await closures.listen();
    opened.push({ bus, closures });
    return closures;
  }

  /** Resolves after queued bus deliveries ran. */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  afterEach(async () => {
    for (const { bus, closures } of opened.splice(0)) {
      await closures.close();
      await bus.close();
    }
  });

  it("cleans up on the destroying instance at once and on the others from the notice", async () => {
    const first = await instance(FIRST_ID);
    const second = await instance(SECOND_ID);
    const onFirst = vi.fn();
    const onSecond = vi.fn();
    first.onRoomDestroy(onFirst);
    second.onRoomDestroy(onSecond);

    const announced = first.announce(ROOM);
    expect(onFirst).toHaveBeenCalledWith(ROOM);
    await announced;
    await flush();

    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(onSecond).toHaveBeenCalledExactlyOnceWith(ROOM);
  });

  it("tells removal listeners only on the instance that removed the room", async () => {
    const first = await instance(FIRST_ID);
    const second = await instance(SECOND_ID);
    const removedOnFirst = vi.fn();
    const removedOnSecond = vi.fn();
    first.onRoomRemovedHere(removedOnFirst);
    second.onRoomRemovedHere(removedOnSecond);

    await first.announce(ROOM);
    await flush();
    // A room found gone, like the touch finds it, was removed by no one here.
    second.cleanUp(ROOM);

    expect(removedOnFirst).toHaveBeenCalledExactlyOnceWith(ROOM);
    expect(removedOnSecond).not.toHaveBeenCalled();
  });

  it("keeps running cleanups when one throws, and logs it", async () => {
    const closures = await instance(FIRST_ID);
    const after = vi.fn();
    closures.onRoomDestroy(() => {
      throw new Error("cleanup failed");
    });
    closures.onRoomDestroy(after);

    closures.cleanUp(ROOM);

    expect(after).toHaveBeenCalledWith(ROOM);
    expect(logs.byEvent("room_cleanup_failed")).toHaveLength(1);
  });

  it("stops calling a listener after it unsubscribes, and stops hearing notices after close", async () => {
    const first = await instance(FIRST_ID);
    const second = await instance(SECOND_ID);
    const removed = vi.fn();
    const onSecond = vi.fn();
    first.onRoomDestroy(removed)();
    second.onRoomDestroy(onSecond);
    await second.close();

    await first.announce(ROOM);
    await flush();

    expect(removed).not.toHaveBeenCalled();
    expect(onSecond).not.toHaveBeenCalled();
  });
});

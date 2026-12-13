import { normalizeRoomCode } from "../lib/roomCode.js";
import type { ManagedRoomStore } from "./RoomStore.js";

/** Told about rooms this instance created or removed. Callbacks must not throw. */
export interface RoomStoreObserver {
  onCreated(roomCode: string): void;
  /** Called once per removal, whatever path removed it; never when nothing was removed. */
  onDestroyed(roomCode: string): void;
}

/** Wraps a store so every create and every removal is reported, whichever caller made it. */
export function observeRoomStore(
  store: ManagedRoomStore,
  observer: RoomStoreObserver,
): ManagedRoomStore {
  const reportRemoval = (code: string, removed: boolean): boolean => {
    if (removed) observer.onDestroyed(normalizeRoomCode(code));
    return removed;
  };
  return {
    create: async (mode, options) => {
      const room = await store.create(mode, options);
      observer.onCreated(room.roomCode);
      return room;
    },
    get: (code) => store.get(code),
    update: (code, mutate) => store.update(code, mutate),
    destroyIf: async (code, shouldDestroy) =>
      reportRemoval(code, await store.destroyIf(code, shouldDestroy)),
    destroy: async (code) => reportRemoval(code, await store.destroy(code)),
    count: () => store.count(),
    listCodes: (options) => store.listCodes(options),
    touchMany: (codes) => store.touchMany(codes),
  };
}

import type { RoomDestroyListener, RoomDestroySource } from "../../lib/roomClosures.js";
import { observeRoomStore } from "../../models/observedRoomStore.js";
import type { ManagedRoomStore } from "../../models/RoomStore.js";

export interface RoomDestroyEvents {
  /** The store, reporting each removal to every listener. */
  store: ManagedRoomStore;
  onRoomDestroy: RoomDestroySource;
}

/** Destroy events like the runtime's, for tests without one: every removal tells each listener. */
export function withRoomDestroyEvents(inner: ManagedRoomStore): RoomDestroyEvents {
  const listeners = new Set<RoomDestroyListener>();
  const store = observeRoomStore(inner, {
    onCreated: () => {},
    onDestroyed: (roomCode) => {
      for (const listener of listeners) listener(roomCode);
    },
  });
  return {
    store,
    onRoomDestroy: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

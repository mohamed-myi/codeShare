import { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";

/**
 * Wraps a store for tests. Rooms from `get` and `create` are deeply frozen copies, so a write
 * outside `update` throws. Each mutator and destroy check runs twice and the first result is
 * dropped, as a shared store does after a write conflict.
 */
export function wrapStoreForPurity(store: RoomStore): RoomStore {
  return {
    create: async (mode) => frozenCopy(await store.create(mode)),
    get: async (code) => {
      const room = await store.get(code);
      return room ? frozenCopy(room) : undefined;
    },
    update: (code, mutate) =>
      store.update(code, (room) => {
        mutate(copyRoom(room));
        return mutate(room);
      }),
    destroyIf: (code, shouldDestroy) =>
      store.destroyIf(code, (room) => {
        shouldDestroy(frozenCopy(room));
        return shouldDestroy(frozenCopy(room));
      }),
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
  };
}

function copyRoom(room: Room): Room {
  return Room.fromJSON(room.toJSON());
}

function frozenCopy(room: Room): Room {
  return deepFreeze(copyRoom(room));
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  if (value instanceof Map) {
    for (const entry of value.values()) deepFreeze(entry, seen);
    lockMap(value);
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(Reflect.get(value, key), seen);
  }
  return Object.freeze(value);
}

// Object.freeze doesn't stop Map writes.
function lockMap(map: Map<unknown, unknown>): void {
  const reject = () => {
    throw new TypeError("Cannot change a frozen room snapshot");
  };
  for (const method of ["set", "delete", "clear"]) {
    Object.defineProperty(map, method, { value: reject });
  }
}

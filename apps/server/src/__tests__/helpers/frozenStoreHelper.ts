import { Room } from "../../models/Room.js";
import type { ManagedRoomStore, RoomStore } from "../../models/RoomStore.js";

/**
 * Wraps a store for tests. Rooms from `get` and `create` are deeply frozen copies, so a write
 * outside `update` throws. Each mutator and destroy check runs twice and the first result is
 * dropped, as a shared store does after a write conflict.
 */
export function wrapStoreForPurity(store: ManagedRoomStore): ManagedRoomStore;
export function wrapStoreForPurity(store: RoomStore): RoomStore;
export function wrapStoreForPurity(store: RoomStore | ManagedRoomStore): RoomStore {
  const wrapped = wrapRoomStore(store);
  if (!("listCodes" in store)) return wrapped;
  const managed: ManagedRoomStore = {
    ...wrapped,
    listCodes: (options) => store.listCodes(options),
    touchMany: (codes) => store.touchMany(codes),
  };
  return managed;
}

function wrapRoomStore(store: RoomStore): RoomStore {
  return {
    create: async (mode, options) => frozenCopy(await store.create(mode, options)),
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

const DATE_SETTERS = Object.getOwnPropertyNames(Date.prototype).filter((name) =>
  name.startsWith("set"),
);

/** Freezes a value and everything it holds. Map, Set and Date writes throw too. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  if (value instanceof Map) {
    for (const entry of value.values()) deepFreeze(entry, seen);
    lockMethods(value, ["set", "delete", "clear"]);
  }
  if (value instanceof Set) {
    for (const member of value) deepFreeze(member, seen);
    lockMethods(value, ["add", "delete", "clear"]);
  }
  if (value instanceof Date) {
    lockMethods(value, DATE_SETTERS);
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(Reflect.get(value, key), seen);
  }
  return Object.freeze(value);
}

// Object.freeze doesn't stop writes through Map, Set or Date methods.
function lockMethods(target: object, methods: readonly string[]): void {
  const reject = () => {
    throw new TypeError("Cannot change a frozen room snapshot");
  };
  for (const method of methods) {
    Object.defineProperty(target, method, { value: reject });
  }
}

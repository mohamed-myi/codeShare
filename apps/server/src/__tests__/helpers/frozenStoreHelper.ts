import { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";

function cloneRoom(room: Room): Room {
  return Room.fromJSON(room.toJSON());
}

const DATE_SETTERS = Object.getOwnPropertyNames(Date.prototype).filter((name) =>
  name.startsWith("set"),
);

function blockMethods(value: object, names: string[]): void {
  for (const name of names) {
    Object.defineProperty(value, name, {
      value: () => {
        throw new TypeError(`Cannot call ${name} on a frozen room snapshot.`);
      },
    });
  }
}

// Object.freeze doesn't stop Map, Set or Date methods from changing them.
function blockBuiltInMutators(value: object): void {
  if (value instanceof Map) blockMethods(value, ["set", "delete", "clear"]);
  if (value instanceof Set) blockMethods(value, ["add", "delete", "clear"]);
  if (value instanceof Date) blockMethods(value, DATE_SETTERS);
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  blockBuiltInMutators(value);
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}

/**
 * Wraps a store so tests catch handlers that break the RoomStore contract.
 * Snapshots from `get` are deeply frozen copies, so changing one throws.
 * Each `mutate` runs once on a discarded copy before the real run, like a store that retries.
 */
export function wrapStoreForPurity(store: RoomStore): RoomStore {
  return {
    create: (mode) => store.create(mode),
    async get(code) {
      const room = await store.get(code);
      return room ? deepFreeze(cloneRoom(room)) : undefined;
    },
    update: (code, mutate) =>
      store.update(code, (room) => {
        mutate(cloneRoom(room));
        return mutate(room);
      }),
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
  };
}

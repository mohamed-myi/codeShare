import type { RoomMode } from "@codeshare/shared";
import type { CreateRoomOptions, Room } from "./Room.js";

/**
 * Async access to room state, so rooms can live outside process memory.
 *
 * Contract:
 * - `get` returns a detached snapshot. Changing it doesn't change the stored room.
 * - `update` runs `mutate` on the stored room, saves the result, increases `version` by 1,
 *   and resolves to the value `mutate` returns. It resolves to `undefined` when the room
 *   doesn't exist, without calling `mutate`. The room given to `mutate` already has the
 *   version it is saved with, so a sync payload built there carries the committed version.
 * - `mutate` is synchronous and must be pure apart from changing the room it is given:
 *   no I/O, timers, socket events or outside state. A shared store may run it more than
 *   once when another writer changes the room first.
 * - When `mutate` throws, nothing is saved and `update` rejects with that error.
 * - Callers emit socket events only after `update` resolves, from the value it returns.
 *   The room passed to `mutate` must not be kept or changed after `update` resolves.
 * - `destroyIf` checks the stored room and removes it in one step, so no write can land
 *   between the check and the delete. `shouldDestroy` follows the rules of `mutate` and must
 *   not change the room. It resolves to true only when the room was removed.
 * - `destroy` resolves to true only when a room was removed.
 */
export interface RoomStore {
  create(mode: RoomMode, options?: CreateRoomOptions): Promise<Room>;
  get(code: string): Promise<Room | undefined>;
  update<T>(code: string, mutate: (room: Room) => T): Promise<T | undefined>;
  destroyIf(code: string, shouldDestroy: (room: Room) => boolean): Promise<boolean>;
  destroy(code: string): Promise<boolean>;
  count(): Promise<number>;
}

/** Store-wide upkeep for the idle sweep and the room TTL refresh. */
export interface RoomUpkeep {
  /** Codes of every live room, a page at a time. A code may repeat while rooms change. */
  listCodes(options?: { pageSize?: number }): AsyncIterable<string>;
  /** Keeps rooms from expiring. Results follow `codes`: false for a room that is gone. */
  touchMany(codes: readonly string[]): Promise<boolean[]>;
}

export type ManagedRoomStore = RoomStore & RoomUpkeep;

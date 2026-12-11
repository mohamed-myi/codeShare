import type { StateVersioned } from "@codeshare/shared";
import type { Room } from "../models/Room.js";

/** A mutator's value with the store version its update commits. */
export interface Committed<T> {
  value: T;
  stateVersion: number;
}

/**
 * Wraps a mutator so the update also returns the version it commits. Works with any update,
 * since the room given to a mutator already has the version it is saved with.
 */
export function committed<T>(mutate: (room: Room) => T): (room: Room) => Committed<T> {
  return (room) => ({ value: mutate(room), stateVersion: room.version });
}

/** Adds the store version of the room state an event came from, so clients can order it. */
export function withStateVersion<P extends object>(
  payload: P,
  stateVersion: number | undefined,
): P & StateVersioned {
  return stateVersion === undefined ? payload : { ...payload, stateVersion };
}
